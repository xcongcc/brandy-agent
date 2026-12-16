import type { ContextBreakdown, Cursor, Entry, Model } from "../mygo";
import { DELETE_ENTRY } from "../lib/deleted-messages";
import { APPROVAL_ENTRY } from "../lib/approval";
import { COMPACTION_ABORTED, COMPACTION_STATUS } from "../lib/compaction-notices";
import { SLIM_ENTRY } from "../lib/context-slim";
import { REVIEW_RESULT_ENTRY } from "../lib/review";
import type { PermissionPolicy } from "../lib/types";
import { oneLineTitle, userText } from "../lib/session-title";
import {
  normalizeUsage,
  sameUsage,
  type Attachment,
  type CommandInfo,
  type ExtensionDialog,
  type PiEvent,
  type SessionStats,
} from "../lib/pi-types";
import type { AssistantBlock, LiveAssistant, ToolRunView } from "../lib/transcript";

// The session state and its pure transitions. Nothing here calls IPC, shows a
// toast, or reads storage; `applyEvent` in store/chat.ts adds those effects.

const now = () => Date.now();

// The id of a message_end entry the renderer added before reading the file.
// pi does not know it, so a fork must use the matching persisted entry.
export const LIVE_ENTRY_PREFIX = "live-";

// The finalError pi's _finishCancelledRetry (agent-session.js) sends in
// auto_retry_end after abort_retry or abort.
const RETRY_CANCELLED = "Retry cancelled";

/**
 * "dormant" is a saved chat restored to the open list after a restart whose pi
 * has not started; `openSummary` starts it when the user opens it.
 */
export type SessionStatus = "dormant" | "loading" | "ready" | "error" | "exited";

export type ErrorSource = "reply" | "overflow" | "compaction";

/** Errors that a successful compaction makes stale. */
function clearedByCompaction(cur: ChatSession): Pick<ChatSession, "error" | "errorSource"> {
  return cur.errorSource ? { error: undefined, errorSource: undefined } : {};
}

/**
 * After a compaction pi reports no context size until the next reply
 * (get_session_stats contextUsage.tokens and percent are null), so the old
 * size is dropped instead of shown as current.
 */
export function withUnknownContextUsage(stats: SessionStats | undefined): SessionStats | undefined {
  if (!stats?.contextUsage) return stats;
  return { ...stats, contextUsage: { ...stats.contextUsage, tokens: null, percent: null } };
}

export type ChatSession = {
  key: string;
  appId?: string;
  companionId?: string;
  replacement?: { companionId?: string };
  // The permission mode a new chat was started with, shown until the bridge
  // reports the session's own mode.
  requestedMode?: PermissionPolicy;
  path?: string;
  // The session file exists on disk: opened from history, produced by a
  // fork or clone, or written by pi after the first assistant message.
  persisted?: boolean;
  // Identifies the start that owns a history placeholder, so a closed and
  // reopened chat ignores the earlier start's result.
  startToken?: number;
  cwd: string;
  /** pi's explicit session name; "" when the session is unnamed or the name was cleared. */
  name: string;
  /**
   * The first user message with text in file order, cut like a list title.
   * The display title is derived by sessionTitle in lib/session-title.
   */
  firstMessage: string;
  /**
   * Settled entries. They change only by appending to a copy of the same array
   * (earlier entry objects kept, in order), by prepending an earlier page into
   * a new array, or by replacing the array with a fresh read. Nothing edits an
   * entry in place; the incremental transcript fold (createTranscriptFolder)
   * relies on this.
   */
  entries: Entry[];
  live: LiveAssistant | null;
  runs: Record<string, ToolRunView>;
  streaming: boolean;
  submitting?: boolean;
  // Sticky for the lifetime of the open chat, even if its first prompt fails.
  hasSubmitted?: boolean;
  compacting: boolean;
  /**
   * Why pi is compacting: pi's compaction_start reason ("manual",
   * "threshold", or "overflow"; another value is shown as is). A compaction
   * the bridge started at brandy's threshold is "threshold" although pi
   * says "manual" (ADR-038).
   */
  compactionReason?: string;
  /**
   * pi runs the compaction outside a run, through its manual path, and
   * refuses a prompt until it ends; `send` waits for it instead.
   */
  compactionBlocksPrompt?: boolean;
  /**
   * The page's tree navigation is running. pi refuses a prompt until it ends,
   * as it may summarize the branch it leaves, and sends no event meanwhile.
   */
  navigating?: boolean;
  /**
   * How many operations that make pi refuse prompts the page has seen end:
   * compactions (compaction_end) and the page's tree navigations. A prompt pi
   * refused is sent again once one of them ended after it was sent.
   */
  blocksEnded?: number;
  /**
   * A sent message waits for such a compaction or navigation to end. The
   * composer is read only meanwhile; cancelHeld keeps the message in the
   * composer instead.
   */
  held?: boolean;
  status: SessionStatus;
  error?: string;
  /**
   * Where `error` came from, when the chat can act on it: a failed reply,
   * an overflow pi could not recover from, or a failed compaction. Errors
   * from starting pi, the bridge, or an extension have none.
   */
  errorSource?: ErrorSource;
  /**
   * The history holds a live entry that a context_edit from pi targets by
   * its file id. The store reads the newest page again once pi settles, so
   * the edit applies to the entry as written.
   */
  rereadAfterRun?: boolean;
  model?: Model | null;
  models: Model[];
  thinking?: string;
  thinkingLevels: string[];
  autoCompaction: boolean;
  draft: string;
  draftRevision?: number;
  stats?: SessionStats;
  context?: ContextBreakdown;
  /**
   * Where the loaded history begins: the cursor of the oldest loaded page, or
   * undefined once the branch root is loaded (ADR-031).
   */
  earlier?: Cursor;
  /** An earlier page is being read. */
  loadingEarlier?: boolean;
  /**
   * The latest entry before the loaded history that carries a todo set, when
   * the newest page has none; the todo list reads it before `entries`.
   */
  todoSnapshot?: Entry;
  commands: CommandInfo[];
  queues: { steering: string[]; followUp: string[] };
  /** pi's automatic retry after a model error; `retryAt` is when the next attempt starts. */
  retry?: { attempt: number; maxAttempts: number; message?: string; retryAt: number };
  /**
   * The user cancelled the retry (Stop retrying or Stop). pi then ends it with
   * "Retry cancelled", which is not shown as an error.
   */
  retryCancelling?: boolean;
  attachments: Attachment[];
  dialogs: ExtensionDialog[];
  statuses: Record<string, string>;
  widgets: Record<string, string[]>;
  extensionTitle?: string;
  /**
   * Events pi sent for this session before the page knew its id, beyond
   * what the page keeps for that time. The chat shows a notice when set.
   */
  droppedEarlyEvents?: number;
  startedAt: number;
};

/** pi exited: it can no longer answer requests, run queued messages, or retry. */
export function reduceExit(cur: ChatSession, error?: string): ChatSession {
  return {
    ...cur,
    status: "exited",
    streaming: false,
    dialogs: [],
    queues: { steering: [], followUp: [] },
    retry: undefined,
    retryCancelling: undefined,
    compacting: false,
    compactionReason: undefined,
    compactionBlocksPrompt: undefined,
    error: error || cur.error,
    // An exited pi cannot compact, so the banner offers Close instead.
    errorSource: undefined,
  };
}

export function updateLive(
  cur: ChatSession,
  kind: "text" | "thinking",
  index: number,
  delta: string,
): LiveAssistant {
  const live: LiveAssistant = cur.live
    ? { ...cur.live, blocks: [...cur.live.blocks] }
    : { blocks: [], startedAt: now(), model: cur.model?.id, provider: cur.model?.provider };
  const block = live.blocks[index];
  if (kind === "thinking") {
    if (!block || block.kind !== "thinking") {
      live.blocks[index] = { kind: "thinking", text: delta };
    } else {
      live.blocks[index] = { ...block, text: block.text + delta };
    }
  } else {
    if (!block || block.kind !== "text") {
      live.blocks[index] = { kind: "text", text: delta };
    } else {
      live.blocks[index] = { ...block, text: block.text + delta };
    }
  }
  return live;
}

export function ensureLive(cur: ChatSession): LiveAssistant {
  return (
    cur.live ?? {
      blocks: [],
      startedAt: now(),
      model: cur.model?.id,
      provider: cur.model?.provider,
    }
  );
}

export function reduceEvent(cur: ChatSession, event: PiEvent): ChatSession {
  switch (event.type) {
    case "agent_start":
    case "turn_start":
      return { ...cur, streaming: true, error: undefined, errorSource: undefined };
    case "agent_settled":
      return { ...cur, streaming: false, retry: undefined, retryCancelling: undefined };
    case "message_start": {
      const msg = event.message;
      if (msg.role === "assistant") {
        const live = ensureLive(cur);
        return {
          ...cur,
          live: {
            ...live,
            model: msg.model ?? live.model,
            provider: msg.provider ?? live.provider,
            usage: msg.usage ?? live.usage,
          },
        };
      }
      return cur;
    }
    case "message_end": {
      const msg = event.message;
      const normalized =
        msg.role === "assistant" ? { ...msg, usage: normalizeUsage(msg.usage) } : msg;
      const entry: Entry = {
        id: `${LIVE_ENTRY_PREFIX}${msg.timestamp ?? now()}-${cur.entries.length}`,
        type: "message",
        message: normalized,
        role: msg.role,
        timestamp:
          typeof msg.timestamp === "number" && Number.isFinite(msg.timestamp)
            ? new Date(msg.timestamp).toISOString()
            : new Date(now()).toISOString(),
      };
      if (msg.role === "assistant") {
        const usage = normalizeUsage(msg.usage);
        return {
          ...cur,
          entries: [...cur.entries, entry],
          live: null,
          // pi writes a new session file once it has an assistant message.
          persisted: true,
          stats: usage
            ? {
                ...cur.stats,
                tokens: usage,
                cost: usage.cost?.total ?? 0,
              }
            : cur.stats,
          ...(msg.stopReason === "error"
            ? { error: msg.errorMessage ?? "model error", errorSource: "reply" as const }
            : {}),
        };
      }
      if (msg.role === "user") {
        // A new chat has no file to read the first message from yet.
        const firstMessage = cur.firstMessage || oneLineTitle(userText(msg.content));
        return { ...cur, entries: [...cur.entries, entry], streaming: true, firstMessage };
      }
      return { ...cur, entries: [...cur.entries, entry] };
    }
    case "message_update": {
      const chunk = event.assistantMessageEvent;
      // The page does not show tool-call arguments while they stream, so a
      // tool-call delta changes the session only through a new usage.
      if (
        chunk.type === "toolcall_delta" &&
        cur.live &&
        (event.usage === undefined || sameUsage(event.usage, cur.live.usage))
      ) {
        return cur;
      }
      const live = ensureLive(cur);
      const next: LiveAssistant = {
        ...live,
        blocks: [...live.blocks],
        usage: normalizeUsage(event.usage) ?? live.usage,
      };
      const index = chunk.contentIndex ?? 0;
      switch (chunk.type) {
        case "text_start":
          next.blocks[index] = { kind: "text", text: "" };
          break;
        case "thinking_start":
          next.blocks[index] = { kind: "thinking", text: "" };
          break;
        case "text_end":
          next.blocks[index] = { kind: "text", text: chunk.content ?? textOf(next.blocks[index]) };
          break;
        case "thinking_end":
          next.blocks[index] = {
            kind: "thinking",
            text: chunk.content ?? textOf(next.blocks[index]),
          };
          break;
        case "toolcall_start": {
          if (chunk.id && chunk.toolName) {
            next.blocks[index] = {
              kind: "tool",
              id: chunk.id,
              name: chunk.toolName,
              args: {},
              run: cur.runs[chunk.id],
            };
          }
          break;
        }
        case "toolcall_end": {
          if (chunk.toolCall) {
            next.blocks[index] = {
              kind: "tool",
              id: chunk.toolCall.id,
              name: chunk.toolCall.name,
              args: chunk.toolCall.arguments,
              run: cur.runs[chunk.toolCall.id],
            };
          }
          break;
        }
        default:
          break;
      }
      return { ...cur, live: next };
    }
    case "tool_execution_start": {
      const runs = {
        ...cur.runs,
        [event.toolCallId]: {
          id: event.toolCallId,
          name: event.toolName,
          args: event.args ?? {},
          text: "",
          running: true,
        },
      };
      return { ...cur, runs, streaming: true };
    }
    case "tool_execution_update": {
      const prev = cur.runs[event.toolCallId];
      const text = partialText(event.partialResult);
      return {
        ...cur,
        runs: {
          ...cur.runs,
          [event.toolCallId]: {
            id: event.toolCallId,
            name: event.toolName,
            args: event.args ?? prev?.args ?? {},
            text: text || prev?.text || "",
            running: true,
          },
        },
      };
    }
    case "tool_execution_end": {
      const prev = cur.runs[event.toolCallId];
      const text = partialText(event.result) || prev?.text || "";
      return {
        ...cur,
        runs: {
          ...cur.runs,
          [event.toolCallId]: {
            id: event.toolCallId,
            name: event.toolName,
            args: prev?.args ?? {},
            text,
            isError: event.isError,
            running: false,
            durationMs: event.durationMs,
          },
        },
      };
    }
    case "entry_appended": {
      const entry = event.entry;
      if (!entry) return cur;
      if (entry.type === "context_edit") {
        if (!entry.targetId || cur.entries.some((item) => item.id === entry.id)) return cur;
        // Entries of this run carry live ids until the file is read again.
        const known = cur.entries.some((item) => item.id === entry.targetId);
        return {
          ...cur,
          entries: [...cur.entries, entry],
          rereadAfterRun: known ? cur.rereadAfterRun : true,
        };
      }
      // Auto approvals: kept for the tool card badge, never shown as a row.
      // Deletion records fold the rows they name; slim records and review
      // outcomes show a row.
      if (
        entry.type === "custom" &&
        (entry.customType === APPROVAL_ENTRY ||
          entry.customType === DELETE_ENTRY ||
          entry.customType === SLIM_ENTRY ||
          entry.customType === REVIEW_RESULT_ENTRY)
      ) {
        if (cur.entries.some((item) => item.id === entry.id)) return cur;
        return { ...cur, entries: [...cur.entries, entry] };
      }
      if (entry.type !== "custom_message") return cur;
      const extra = entry as Entry & { content?: unknown; details?: unknown; display?: boolean };
      if (extra.display === false) return cur;
      if (cur.entries.some((item) => item.id === entry.id)) return cur;
      return {
        ...cur,
        entries: [
          ...cur.entries,
          { ...entry, message: entry.message ?? extra.content, data: entry.data ?? extra.details },
        ],
      };
    }
    case "queue_update":
      return { ...cur, queues: { steering: event.steering ?? [], followUp: event.followUp ?? [] } };
    case "session_info_changed":
      // An absent or empty name is a clear (pi's getSessionName is undefined).
      return { ...cur, name: (event.name ?? "").trim() };
    case "thinking_level_changed":
      return { ...cur, thinking: event.level };
    case "compaction_start":
      return {
        ...cur,
        compacting: true,
        compactionReason:
          event.reason === "manual" && cur.statuses[COMPACTION_STATUS]
            ? "threshold"
            : event.reason || undefined,
        compactionBlocksPrompt: event.reason === "manual" || undefined,
        // pi recognised the failed reply as a context overflow and recovers
        // from it; the compaction row says so while it runs.
        ...(event.reason === "overflow" && cur.errorSource === "reply"
          ? { error: undefined, errorSource: undefined }
          : {}),
      };
    case "compaction_end": {
      if (event.result) {
        const entry: Entry = {
          id: `compaction-${now()}`,
          type: "compaction",
          summary: event.result.summary,
          tokensBefore: event.result.tokensBefore,
          firstKeptEntryId: event.result.firstKeptEntryId,
        };
        return {
          ...cur,
          compacting: false,
          compactionReason: undefined,
          compactionBlocksPrompt: undefined,
          blocksEnded: (cur.blocksEnded ?? 0) + 1,
          entries: [...cur.entries, entry],
          stats: withUnknownContextUsage(cur.stats),
          ...clearedByCompaction(cur),
        };
      }
      const error = event.errorMessage || (event.aborted ? COMPACTION_ABORTED : undefined);
      return {
        ...cur,
        compacting: false,
        compactionReason: undefined,
        compactionBlocksPrompt: undefined,
        blocksEnded: (cur.blocksEnded ?? 0) + 1,
        ...(error
          ? {
              error,
              errorSource:
                event.reason === "overflow" ? ("overflow" as const) : ("compaction" as const),
            }
          : {}),
      };
    }
    case "auto_retry_start":
      return {
        ...cur,
        // The retry row shows the model error while pi retries; any other
        // error stays in the banner.
        ...(cur.error === event.errorMessage ? { error: undefined, errorSource: undefined } : {}),
        // A cancel applies to one wait. A new attempt that fails again is
        // reported even if an earlier Stop retrying came too late.
        retryCancelling: undefined,
        retry: {
          attempt: event.attempt,
          maxAttempts: event.maxAttempts,
          message: event.errorMessage,
          retryAt: now() + Math.max(0, event.delayMs ?? 0),
        },
      };
    case "auto_retry_end": {
      // Only pi's own cancel message is hidden, so a real failure that ends
      // the retry after a late cancel is still reported.
      const cancelled = cur.retryCancelling && event.finalError === RETRY_CANCELLED;
      return {
        ...cur,
        retry: undefined,
        retryCancelling: undefined,
        ...(event.success || cancelled
          ? { error: undefined, errorSource: undefined }
          : event.finalError
            ? { error: event.finalError, errorSource: "reply" as const }
            : {}),
      };
    }
    case "extension_error":
      return {
        ...cur,
        error: `${event.extensionPath ?? "extension"}: ${event.error ?? "error"}`,
        errorSource: undefined,
      };
    default:
      return cur;
  }
}

function textOf(block: AssistantBlock | undefined): string {
  if (!block) return "";
  if (block.kind === "text" || block.kind === "thinking") return block.text;
  return "";
}

function partialText(result: unknown): string {
  if (!result || typeof result !== "object") return "";
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (block && typeof block === "object" && (block as { type?: string }).type === "text") {
        return String((block as { text?: string }).text ?? "");
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}
