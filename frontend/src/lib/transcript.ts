import type { Entry } from "../mygo";
import { t } from "./i18n";
import { APPROVAL_ENTRY, approvalBadgeOf, type ApprovalBadge } from "./approval";
import { slimRecordOf, type SlimCount } from "./context-slim";
import { PLAN_EXECUTE_ENTRY } from "./plan-approval";
import {
  REVIEW_ENTRY,
  REVIEW_RESULT_ENTRY,
  reviewOutcomeOf,
  reviewRequestOf,
  type ReviewOutcomeView,
  type ReviewRequestView,
} from "./review";
import {
  compactedEntries,
  deletedEntries,
  isDeleteRecord,
  type DeletedMark,
  type DeletedState,
} from "./deleted-messages";
import {
  normalizeUsage,
  type AgentMessage,
  type ContentBlock,
  type ImageContent,
  type SessionStats,
  type Usage,
} from "./pi-types";

export type ToolResultView = {
  id: string;
  name: string;
  text: string;
  images: ImageContent[];
  details?: unknown;
  isError: boolean;
  durationMs?: number;
  usage?: Usage;
};

export type ToolRunView = {
  id: string;
  name: string;
  args: Record<string, unknown>;
  text: string;
  isError?: boolean;
  running: boolean;
  durationMs?: number;
};

export type ToolBlock = {
  kind: "tool";
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: ToolResultView;
  run?: ToolRunView;
  /** Set when the AI check approved this call in Auto mode. */
  approval?: ApprovalBadge;
};

export type AssistantBlock =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string; redacted?: boolean }
  | { kind: "image"; image: ImageContent }
  | ToolBlock;

/**
 * What pi's latest context_edit on the branch did to an entry: "removed"
 * (replacement null) or "replaced". The entry stays in the session file and
 * the transcript; only the model context changes.
 */
export type ContextEdit = "removed" | "replaced";

/**
 * User and assistant rows that a compaction summarized carry `compacted` and
 * cannot be deleted (ADR-037).
 */
export type ChatItem =
  | {
      kind: "user";
      id: string;
      text: string;
      images: ImageContent[];
      timestamp?: string;
      contextEdit?: ContextEdit;
      compacted?: boolean;
    }
  | {
      kind: "assistant";
      id: string;
      blocks: AssistantBlock[];
      model?: string;
      provider?: string;
      usage?: Usage;
      durationMs?: number;
      error?: string;
      stopReason?: string;
      timestamp?: string;
      live?: boolean;
      contextEdit?: ContextEdit;
      compacted?: boolean;
    }
  | {
      kind: "notification";
      id: string;
      name?: string;
      status?: string;
      error?: string;
      exitCode?: number;
    }
  | {
      kind: "tool";
      id: string;
      tool: ToolBlock;
      contextEdit?: ContextEdit;
    }
  | {
      kind: "compaction";
      id: string;
      summary: string;
      tokensBefore?: number;
    }
  | {
      kind: "branch";
      id: string;
      summary: string;
      fromId?: string;
    }
  | {
      kind: "note";
      id: string;
      text: string;
      contextEdit?: ContextEdit;
    }
  | {
      /**
       * The user approved a plan and its run started. The model input is not
       * shown; the edited plan and the notes the user added in plan review are.
       */
      kind: "plan-approved";
      id: string;
      plan?: string;
      notes?: string;
    }
  | {
      /** A review started (ADR-044): what is reviewed. The diff the model got is not shown. */
      kind: "review-request";
      id: string;
      review: ReviewRequestView;
    }
  | {
      /** How a review ended: the verdict and findings, or why there is none. */
      kind: "review-result";
      id: string;
      result: ReviewOutcomeView;
    }
  | {
      /** The user slimmed the context (ADR-040): what was taken out and the turns kept. */
      kind: "slimmed";
      id: string;
      slim: SlimCount;
      keep: number;
    }
  | {
      /**
       * Consecutive rows of one deletion, folded. `restore` is the entry id
       * an undo sends for the whole deletion.
       */
      kind: "deleted";
      id: string;
      rows: ChatItem[];
      state: DeletedState;
      restore: string;
    };

export type LiveAssistant = {
  blocks: AssistantBlock[];
  startedAt: number;
  model?: string;
  provider?: string;
  usage?: Usage;
};

export function messageContent(msg: AgentMessage | null): ContentBlock[] {
  if (!msg) return [];
  if (msg.role === "user" || msg.role === "custom") {
    if (typeof msg.content === "string") return [{ type: "text", text: msg.content }];
    return msg.content as ContentBlock[];
  }
  if (msg.role === "assistant") return msg.content;
  if (msg.role === "toolResult") return msg.content as ContentBlock[];
  return [];
}

export function contentText(content: ContentBlock[]): string {
  return content
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

export function imagesOf(content: ContentBlock[]): ImageContent[] {
  return content.filter((b): b is ImageContent => b.type === "image");
}

function isToolCall(block: ContentBlock): block is Extract<ContentBlock, { type: "toolCall" }> {
  return block.type === "toolCall";
}

function toolResultView(msg: AgentMessage): ToolResultView | null {
  if (msg.role !== "toolResult") return null;
  const content = msg.content;
  return {
    id: msg.toolCallId,
    name: msg.toolName,
    text: contentText(content),
    images: imagesOf(content),
    details: msg.details,
    isError: Boolean(msg.isError),
    durationMs: msg.durationMs,
    usage: normalizeUsage(msg.usage),
  };
}

function assistantBlocks(
  content: ContentBlock[],
  results: Map<string, ToolResultView>,
  runs: Record<string, ToolRunView>,
  approvals: Map<string, ApprovalBadge>,
): AssistantBlock[] {
  const out: AssistantBlock[] = [];
  for (const block of content) {
    if (block.type === "text") out.push({ kind: "text", text: block.text });
    else if (block.type === "thinking")
      out.push({ kind: "thinking", text: block.thinking, redacted: block.redacted });
    else if (block.type === "image") out.push({ kind: "image", image: block });
    else if (isToolCall(block)) {
      out.push({
        kind: "tool",
        id: block.id,
        name: block.name,
        args: block.arguments ?? {},
        result: results.get(block.id),
        run: runs[block.id],
        approval: approvals.get(block.id),
      });
    }
  }
  return out;
}

/** Settled history: transcript rows for `entries` plus the tool results by call id. */
export type FoldedEntries = {
  items: ChatItem[];
  results: Map<string, ToolResultView>;
  /** Auto approvals by tool call id. */
  approvals: Map<string, ApprovalBadge>;
};

/** What a row reads besides its own entry: tool results, runs, and approvals by call id. */
type RowContext = {
  results: Map<string, ToolResultView>;
  approvals: Map<string, ApprovalBadge>;
  /** Call ids that an assistant entry contains; their results get no row of their own. */
  paired: Set<string>;
  runs: Record<string, ToolRunView>;
  /** The latest context edit of each target entry id. */
  edits: Map<string, ContextEdit>;
};

/** Full fold state: the rows plus where each tool call id is shown. */
type FoldState = RowContext & {
  items: ChatItem[];
  /** The entry each row was built from, by row index. */
  sources: Entry[];
  /** Row indexes of the assistant rows that contain a call. */
  owners: Map<string, number[]>;
  /** Row indexes of the tool rows for a result with no assistant call. */
  standalone: Map<string, number[]>;
};

function approvalOf(entry: Entry): ApprovalBadge | undefined {
  return entry.type === "custom" && entry.customType === APPROVAL_ENTRY
    ? approvalBadgeOf(entry.data)
    : undefined;
}

function messageOf(entry: Entry): AgentMessage | null {
  return entry.type === "message" && entry.message ? (entry.message as AgentMessage) : null;
}

/**
 * The target and effect of a context_edit entry, or null for any other entry.
 * The page's entries are one branch path in order, so a later edit of the
 * same target replaces an earlier one, as in pi's buildSessionProjection.
 */
export function contextEditOf(entry: Entry): { targetId: string; edit: ContextEdit } | null {
  if (entry.type !== "context_edit" || !entry.targetId) return null;
  return { targetId: entry.targetId, edit: entry.replacement === null ? "removed" : "replaced" };
}

function callIds(msg: Extract<AgentMessage, { role: "assistant" }>): string[] {
  return msg.content.filter(isToolCall).map((block) => block.id);
}

/** Records what `entry` adds to the tool results, approvals, and paired call ids. */
function indexEntry(entry: Entry, ctx: RowContext): void {
  const edit = contextEditOf(entry);
  if (edit) {
    ctx.edits.set(edit.targetId, edit.edit);
    return;
  }
  const badge = approvalOf(entry);
  if (badge) {
    ctx.approvals.set(badge.toolCallId, badge);
    return;
  }
  const msg = messageOf(entry);
  if (msg?.role === "toolResult") {
    const view = toolResultView(msg);
    if (view) ctx.results.set(view.id, view);
  } else if (msg?.role === "assistant") {
    for (const id of callIds(msg)) ctx.paired.add(id);
  }
}

/** The approval row: the edited plan and the notes the bridge kept in the message's details. */
function planApproved(id: string, details: unknown): ChatItem {
  const row: Extract<ChatItem, { kind: "plan-approved" }> = { kind: "plan-approved", id };
  if (details && typeof details === "object") {
    const { plan, notes } = details as { plan?: unknown; notes?: unknown };
    if (typeof plan === "string" && plan.trim()) row.plan = plan;
    if (typeof notes === "string" && notes.trim()) row.notes = notes;
  }
  return row;
}

/** The review request row, or null when the details are not a review's. */
function reviewRequestRow(id: string, details: unknown): ChatItem | null {
  const review = reviewRequestOf(details);
  return review ? { kind: "review-request", id, review } : null;
}

/** The row for one settled entry, or null when the entry has no row of its own. */
function entryRow(entry: Entry, ctx: RowContext): ChatItem | null {
  switch (entry.type) {
    case "message": {
      const msg = messageOf(entry);
      if (!msg) return null;
      if (msg.role === "user") {
        const content = messageContent(msg);
        return {
          kind: "user",
          id: entry.id,
          text: contentText(content),
          images: imagesOf(content),
          timestamp: entry.timestamp,
          contextEdit: ctx.edits.get(entry.id),
        };
      }
      if (msg.role === "assistant") {
        const blocks = assistantBlocks(msg.content, ctx.results, ctx.runs, ctx.approvals);
        if (blocks.length === 0) return null;
        return {
          kind: "assistant",
          id: entry.id,
          blocks,
          model: msg.model,
          provider: msg.provider,
          usage: normalizeUsage(msg.usage),
          durationMs: msg.durationMs,
          error: msg.stopReason === "error" ? msg.errorMessage : undefined,
          stopReason: msg.stopReason,
          timestamp: entry.timestamp,
          contextEdit: ctx.edits.get(entry.id),
        };
      }
      if (msg.role === "toolResult") {
        if (ctx.paired.has(msg.toolCallId)) return null;
        const view = ctx.results.get(msg.toolCallId);
        if (!view) return null;
        return {
          kind: "tool",
          id: entry.id,
          tool: {
            kind: "tool",
            id: view.id,
            name: view.name,
            args: {},
            result: view,
            approval: ctx.approvals.get(view.id),
          },
          contextEdit: ctx.edits.get(entry.id),
        };
      }
      // A custom message of the current run, before the file is read again.
      if (msg.role === "custom" && msg.customType === PLAN_EXECUTE_ENTRY) {
        return planApproved(entry.id, msg.details);
      }
      if (msg.role === "custom" && msg.customType === REVIEW_ENTRY) {
        return reviewRequestRow(entry.id, msg.details);
      }
      return null;
    }
    case "compaction":
      return {
        kind: "compaction",
        id: entry.id,
        summary: entry.summary ?? "",
        tokensBefore: entry.tokensBefore,
      };
    case "branch_summary":
      return {
        kind: "branch",
        id: entry.id,
        summary: entry.summary ?? "",
        fromId: entry.fromId,
      };
    case "custom": {
      if (entry.customType === REVIEW_RESULT_ENTRY) {
        const result = reviewOutcomeOf(entry.data);
        return result ? { kind: "review-result", id: entry.id, result } : null;
      }
      const record = slimRecordOf(entry);
      if (!record) return null;
      const { keep, ...slim } = record;
      return { kind: "slimmed", id: entry.id, slim, keep };
    }
    case "custom_message": {
      // Go passes a custom message's details as `data`.
      if (entry.customType === PLAN_EXECUTE_ENTRY) return planApproved(entry.id, entry.data);
      // The review's model input holds the whole diff; the row shows what was reviewed.
      if (entry.customType === REVIEW_ENTRY) return reviewRequestRow(entry.id, entry.data);
      // pi writes {customType, content, display} with no role wrapper. Older
      // files may carry a full message object instead.
      const raw = entry.message;
      const msg =
        raw && typeof raw === "object" && "role" in raw
          ? (raw as AgentMessage)
          : ({ role: "custom", content: raw ?? "" } as AgentMessage);
      const text = contentText(messageContent(msg));
      if (entry.customType === "background-task-notification") {
        return { kind: "notification", id: entry.id, ...backgroundNotification(text, entry.data) };
      }
      return text
        ? { kind: "note", id: entry.id, text, contextEdit: ctx.edits.get(entry.id) }
        : null;
    }
    default:
      return null;
  }
}

function addIndex(map: Map<string, number[]>, id: string, index: number): void {
  const list = map.get(id);
  if (list) list.push(index);
  else map.set(id, [index]);
}

/** Appends `row`, built from `entry`, and records which call ids it shows. */
function addRow(state: FoldState, items: ChatItem[], entry: Entry, row: ChatItem): void {
  const index = items.length;
  items.push(row);
  state.sources[index] = entry;
  if (row.kind === "assistant") {
    for (const block of row.blocks) {
      if (block.kind === "tool") addIndex(state.owners, block.id, index);
    }
  } else if (row.kind === "tool") {
    addIndex(state.standalone, row.tool.id, index);
  }
}

function foldState(entries: Entry[], runs: Record<string, ToolRunView>): FoldState {
  const state: FoldState = {
    items: [],
    sources: [],
    owners: new Map(),
    standalone: new Map(),
    results: new Map(),
    approvals: new Map(),
    paired: new Set(),
    runs,
    edits: new Map(),
  };
  for (const entry of entries) indexEntry(entry, state);
  for (const entry of entries) {
    const row = entryRow(entry, state);
    if (row) addRow(state, state.items, entry, row);
  }
  return state;
}

/**
 * Folds settled entries into transcript rows. It does not read the live
 * assistant, so a caller can keep the result while only `live` changes.
 */
export function foldEntries(
  entries: Entry[],
  runs: Record<string, ToolRunView> = {},
): FoldedEntries {
  const { items, results, approvals } = foldState(entries, runs);
  return { items, results, approvals };
}

/**
 * Folds a session's entries as they grow, rebuilding only the rows whose
 * inputs changed. The result always equals `foldEntries(entries, runs)`.
 */
export type TranscriptFolder = {
  /**
   * Returns the previous result for the same `entries` and `runs`, otherwise a
   * new result. Rows whose entry, tool results, runs, and approvals are
   * unchanged keep their objects; `items` is a new array when any row changed.
   * Relies on the `ChatSession.entries` invariant: entries only grow by
   * appending to the same array lineage or are replaced by a fresh read.
   */
  fold(entries: Entry[], runs: Record<string, ToolRunView>): FoldedEntries;
  /** Drops the last session's state, so the next call folds every entry. */
  reset(): void;
};

export function createTranscriptFolder(): TranscriptFolder {
  let entries: Entry[] | null = null;
  let first: Entry | undefined;
  let last: Entry | undefined;
  let runCount = 0;
  let state: FoldState | null = null;
  let out: FoldedEntries | null = null;

  // The rows after `added` entries were appended and `runs` replaced, or null
  // when only a full fold gives the right rows. Unchanged rows keep their objects.
  const grow = (
    cur: FoldState,
    added: Entry[],
    runs: Record<string, ToolRunView>,
  ): FoldedEntries | null => {
    const dirty = new Set<number>();
    const mark = (map: Map<string, number[]>, id: string) => {
      for (const index of map.get(id) ?? []) dirty.add(index);
    };
    if (runs !== cur.runs) {
      let kept = 0;
      for (const id of Object.keys(runs)) {
        if (Object.hasOwn(cur.runs, id)) kept++;
        if (runs[id] !== cur.runs[id]) mark(cur.owners, id);
      }
      // A removed run changes rows that the loop above does not visit.
      if (kept !== runCount) return null;
    }
    // An assistant call that pairs an earlier standalone result removes that
    // result's row and shifts the rows after it.
    const orphans = new Set<string>();
    const paired = new Set<string>();
    for (const entry of added) {
      // A context edit changes an earlier row; edits are rare, so fold again.
      if (entry.type === "context_edit") return null;
      const msg = messageOf(entry);
      if (msg?.role === "toolResult") {
        if (!cur.paired.has(msg.toolCallId) && !paired.has(msg.toolCallId)) {
          orphans.add(msg.toolCallId);
        }
      } else if (msg?.role === "assistant") {
        for (const id of callIds(msg)) {
          if (cur.standalone.has(id) || orphans.has(id)) return null;
          paired.add(id);
        }
      }
    }

    cur.runs = runs;
    let items = cur.items;
    for (const entry of added) {
      indexEntry(entry, cur);
      const badge = approvalOf(entry);
      const msg = messageOf(entry);
      const call = badge?.toolCallId ?? (msg?.role === "toolResult" ? msg.toolCallId : null);
      // Every row for the call shows its latest result and approval.
      if (call !== null) {
        mark(cur.owners, call);
        mark(cur.standalone, call);
      }
      const row = entryRow(entry, cur);
      if (!row) continue;
      if (items === cur.items) items = cur.items.slice();
      addRow(cur, items, entry, row);
    }
    for (const index of dirty) {
      const row = entryRow(cur.sources[index]!, cur);
      if (!row) return null;
      if (items === cur.items) items = cur.items.slice();
      items[index] = row;
    }
    cur.items = items;
    return { items, results: cur.results, approvals: cur.approvals };
  };

  return {
    fold(next, runs) {
      if (out && state && next === entries && runs === state.runs) return out;
      let result: FoldedEntries | null = null;
      const n = entries?.length ?? 0;
      // O(1) append check: the reducer appends to a copy of the same array or
      // replaces it with a fresh read, whose entries are new objects.
      if (
        state &&
        (next === entries ||
          (n > 0 && next.length > n && next[0] === first && next[n - 1] === last))
      ) {
        const added = next === entries ? [] : next.slice(n);
        result = grow(state, added, runs);
        if (result && added.length > 0) last = added[added.length - 1];
      }
      if (!result) {
        state = foldState(next, runs);
        result = { items: state.items, results: state.results, approvals: state.approvals };
        first = next[0];
        last = next[next.length - 1];
      }
      entries = next;
      runCount = Object.keys(runs).length;
      out = result;
      return result;
    },
    reset() {
      entries = null;
      first = last = undefined;
      runCount = 0;
      state = null;
      out = null;
    },
  };
}

/** The streaming assistant row, with tool results and runs from the folded history. */
export function liveItem(
  live: LiveAssistant | null,
  results: Map<string, ToolResultView>,
  runs: Record<string, ToolRunView> = {},
  approvals: Map<string, ApprovalBadge> = new Map(),
): ChatItem | null {
  if (live && live.blocks.length > 0) {
    const blocks: AssistantBlock[] = live.blocks
      .filter((block): block is AssistantBlock => Boolean(block))
      .map((block) => {
        if (block.kind === "tool") {
          return {
            ...block,
            result: results.get(block.id) ?? block.result,
            run: runs[block.id] ?? block.run,
            approval: approvals.get(block.id) ?? block.approval,
          };
        }
        return block;
      });
    return {
      kind: "assistant",
      id: `live-${live.startedAt}`,
      blocks,
      model: live.model,
      provider: live.provider,
      usage: live.usage,
      live: true,
    };
  }
  return null;
}

/** What the user deleted and what a compaction summarized, by entry id. */
export type RowMarks = {
  deleted: Map<string, DeletedMark>;
  compacted: Set<string>;
};

export function rowMarks(entries: readonly Entry[]): RowMarks {
  return { deleted: deletedEntries(entries), compacted: compactedEntries(entries) };
}

const NO_MARKS: RowMarks = { deleted: new Map(), compacted: new Set() };

/**
 * Keeps the marks of a growing entry list: appended entries that are not a
 * deletion record, a context edit, or a compaction leave them as they are,
 * so a new message or a tool event reads only the new entries.
 */
export function createRowMarker(): (entries: Entry[]) => RowMarks {
  let seen: Entry[] | null = null;
  let first: Entry | undefined;
  let length = 0;
  let marks = NO_MARKS;
  return (entries) => {
    if (entries === seen) return marks;
    let same = seen !== null && entries.length >= length && entries[0] === first;
    for (let i = length; same && i < entries.length; i++) {
      const entry = entries[i]!;
      if (entry.type === "context_edit" || entry.type === "compaction" || isDeleteRecord(entry)) {
        same = false;
      }
    }
    if (!same) {
      marks = rowMarks(entries);
      first = entries[0];
    }
    seen = entries;
    length = entries.length;
    return marks;
  };
}

/**
 * Applies the marks to settled rows. A run of consecutive rows of one
 * deletion folds into one "deleted" row, so each deletion has its own Undo; a group whose rows are the
 * same objects as in `previous` keeps its object, so the memoized row does
 * not render again. A compacted row becomes a marked copy, kept in `copies`
 * for as long as the folded row is the same object.
 */
export function applyMarks(
  items: ChatItem[],
  marks: RowMarks,
  previous: ChatItem[] = [],
  copies: WeakMap<ChatItem, ChatItem> = new WeakMap(),
): ChatItem[] {
  if (marks.deleted.size === 0 && marks.compacted.size === 0) return items;
  const before = new Map<string, Extract<ChatItem, { kind: "deleted" }>>();
  for (const item of previous) if (item.kind === "deleted") before.set(item.id, item);
  const out: ChatItem[] = [];
  let group: ChatItem[] = [];
  let mark: DeletedMark | undefined;
  const flush = () => {
    if (group.length === 0 || !mark) return;
    const id = `deleted-${group[0]!.id}`;
    const old = before.get(id);
    const same =
      old?.state === mark.state &&
      old.restore === mark.record &&
      old.rows.length === group.length &&
      old.rows.every((row, i) => row === group[i]);
    out.push(
      same ? old : { kind: "deleted", id, rows: group, state: mark.state, restore: mark.record },
    );
    group = [];
  };
  for (const item of items) {
    const deleted = marks.deleted.get(item.id);
    if (deleted) {
      if (deleted !== mark) flush();
      mark = deleted;
      group.push(item);
      continue;
    }
    flush();
    if ((item.kind === "user" || item.kind === "assistant") && marks.compacted.has(item.id)) {
      let copy = copies.get(item);
      if (!copy) {
        copy = { ...item, compacted: true };
        copies.set(item, copy);
      }
      out.push(copy);
    } else {
      out.push(item);
    }
  }
  flush();
  return out;
}

export function buildTranscript(
  entries: Entry[],
  live: LiveAssistant | null,
  runs: Record<string, ToolRunView> = {},
): ChatItem[] {
  const { items, results, approvals } = foldEntries(entries, runs);
  const tail = liveItem(live, results, runs, approvals);
  const rows = applyMarks(items, rowMarks(entries));
  return tail ? [...rows, tail] : rows;
}

/** A short target for a tool row, derived from common argument shapes. */
export function toolTarget(name: string, args: Record<string, unknown>): string {
  const str = (key: string) => (typeof args[key] === "string" ? (args[key] as string) : "");
  switch (name) {
    case "bash":
      return str("command");
    case "read":
    case "write":
    case "edit":
      return str("path");
    case "grep":
    case "find":
      return [str("pattern"), str("path")].filter(Boolean).join("  ");
    case "ls":
      return str("path") || ".";
    case "todo":
      return str("action");
    case "ask_user_question": {
      const questions = Array.isArray(args.questions) ? args.questions.length : 0;
      if (!questions) return "";
      return questions === 1 ? t("1 question") : t("{count} questions", { count: questions });
    }
    case "subagent":
      return str("description") || str("agent") || "";
    default: {
      const first = Object.values(args).find((v) => typeof v === "string") as string | undefined;
      return first ?? "";
    }
  }
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringField(data: Record<string, unknown> | null, key: string): string {
  const value = data?.[key];
  return typeof value === "string" ? value : "";
}

function xmlTag(text: string, name: string): string {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text);
  if (!match?.[1]) return "";
  return match[1]
    .trim()
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function backgroundNotification(
  content: string,
  details: unknown,
): {
  name?: string;
  status?: string;
  error?: string;
  exitCode?: number;
} {
  const data = recordValue(details);
  const rawExit = data?.["exitCode"];
  const exitText = xmlTag(content, "exit-code");
  const exitCode = typeof rawExit === "number" ? rawExit : exitText ? Number(exitText) : undefined;
  return {
    name: stringField(data, "name") || xmlTag(content, "task-name") || undefined,
    status: stringField(data, "status") || xmlTag(content, "status") || undefined,
    error: stringField(data, "error") || xmlTag(content, "error") || undefined,
    exitCode: exitCode != null && Number.isFinite(exitCode) ? exitCode : undefined,
  };
}

/** A compact label for usage in the header. */
export function usageLabel(usage?: Usage, stats?: SessionStats): string | null {
  if (stats?.contextUsage?.percent != null) {
    return `${Math.round(stats.contextUsage.percent)}%`;
  }
  if (!usage) return null;
  return `${Math.round(usage.totalTokens / 1000)}k`;
}
