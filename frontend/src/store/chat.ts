import { toast } from "../lib/toast";
import { create } from "zustand";

import type { Cursor, Event, Model, Page, SessionInfo, Transcript } from "../mygo";
import { api } from "../lib/api";
import type { PermissionPolicy } from "../lib/types";
import { t } from "../lib/i18n";
import { localizeNotice } from "../lib/bridge-notices";
import { approveCommand, PLAN_STATUS, type PlanReview } from "../lib/plan-approval";
import { THINKING_OFF, thinkingOffProblemText } from "../lib/thinking-off";
import type {
  Attachment,
  CommandInfo,
  ExtensionDialog,
  ExtensionUIRequest,
  ExtensionUIResponse,
  PiEvent,
  SessionStats,
} from "../lib/pi-types";
import { buildTranscript, type ChatItem } from "../lib/transcript";
import {
  LIVE_ENTRY_PREFIX,
  reduceEvent,
  reduceExit,
  updateLive,
  withUnknownContextUsage,
  type ChatSession,
} from "./session-reducer";

export type { ChatSession, SessionStatus } from "./session-reducer";

// Messages of sessions.ErrLeafNotFound and sessions.ErrHistoryChanged in
// internal/sessions.
const LEAF_NOT_FOUND = "session leaf is not in the session file";
const HISTORY_CHANGED = "session history changed";

// How Go reports a failed compact command (internal/agent): pi's
// success:false answer is an ErrCommand, "pi compact: <message>", and the
// command deadline reads "pi compact timed out after <timeout>: ...".
const COMPACT_REJECTED = "pi compact: ";
const COMPACT_TIMED_OUT = "pi compact timed out";
// pi's refusal of a prompt during a compaction outside a run (pi 1.6 to 1.10):
// "Cannot submit a prompt while compaction is in progress. ...".
const COMPACTION_REFUSED = "compaction is in progress";

/**
 * How a manual compaction ended. "reported": pi refused or failed it and
 * sent compaction_end with the reason, which the chat shows. "timeout": the
 * command deadline passed; pi may still finish and send compaction_end.
 */
export type CompactOutcome = "compacted" | "reported" | "timeout" | "no-session";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The draft of a chat that has not started yet. */
export type BlankDraft = { text: string; attachments: Attachment[] };

type Store = {
  sessions: Record<string, ChatSession>;
  activeKey: string | null;
  orphan: Record<string, Event[]>;
  /** The composer draft before the first message starts a chat. */
  blankDraft: BlankDraft;
  setBlankDraft: (next: BlankDraft | ((current: BlankDraft) => BlankDraft)) => void;
  /** The permission mode picked on the blank composer for the next new chat. */
  blankMode: PermissionPolicy | undefined;
  setBlankMode: (mode: PermissionPolicy | undefined) => void;
  /** Shows an open chat; a dormant chat is not shown until `openSummary` starts it. */
  setActive: (key: string | null) => void;
  /**
   * Opens a saved chat: shows it if it is open, else starts pi for it. A
   * dormant chat starts in place.
   */
  openSummary: (input: { path: string; title: string; cwd: string }) => Promise<void>;
  /**
   * Lists saved chats as open but dormant, without starting pi, after those
   * already open. Used when the open list is restored after a restart.
   */
  restoreDormant: (chats: Array<{ path: string; title: string; cwd: string }>) => void;
  startNew: (input: {
    cwd: string;
    companionId?: string;
    draft?: string;
    attachments?: Attachment[];
    /** The mode chosen on the blank composer; empty uses the default. */
    permissionMode?: PermissionPolicy;
  }) => Promise<string | undefined>;
  close: (key: string) => Promise<void>;
  send: (key: string, text: string, behavior?: "steer" | "followUp") => Promise<void>;
  /**
   * Stops the run. While pi is streaming, the queued messages first move back
   * to the composer (clear_queue), so pi does not run them after the abort.
   */
  stop: (key: string) => Promise<void>;
  /** Moves every queued message back to the composer; pi cannot remove one. */
  takeQueue: (key: string) => Promise<void>;
  /** Cancels pi's pending automatic retry. */
  abortRetry: (key: string) => Promise<void>;
  /** Keeps a message held during a compaction in the composer, unsent. */
  cancelHeld: (key: string) => void;
  /**
   * Compacts the context. Success clears a reply or compaction error and
   * refreshes the stats, since pi sends no agent_settled after a manual
   * compaction. Other failures than the outcomes reject. A focus that is not
   * blank tells pi's summary what to keep.
   */
  compact: (key: string, focus?: string) => Promise<CompactOutcome>;
  /** Hides the session's error banner; the session stays open. */
  dismissError: (key: string) => void;
  setDraft: (key: string, draft: string) => void;
  addAttachment: (key: string, attachment: Attachment) => void;
  removeAttachment: (key: string, id: string) => void;
  respondDialog: (
    key: string,
    dialogId: string,
    response: Omit<ExtensionUIResponse, "id">,
  ) => Promise<void>;
  dismissDialog: (key: string, dialogId: string) => void;
  refreshTranscript: (key: string, leafId?: string) => Promise<void>;
  /**
   * Prepends the page of history before the oldest loaded entry. A call while
   * one is loading, or without an earlier page, does nothing; failures are
   * shown as toasts.
   */
  loadEarlier: (key: string) => Promise<void>;
  refreshContext: (key: string) => Promise<void>;
  fork: (key: string, entryId: string) => Promise<boolean>;
  clone: (key: string) => Promise<boolean>;
  navigateTree: (key: string, entryId: string, summarize: boolean) => Promise<void>;
  /**
   * Deletes a message from the model context through the bridge (ADR-037)
   * and reads the branch again. Resolves false when nothing was sent: the
   * chat is busy or the message is not saved yet. A refusal from the bridge
   * arrives as a notice.
   */
  deleteMessages: (key: string, entryId: string) => Promise<boolean>;
  /** Undoes the deletions holding `entryIds`, then reads the branch again. */
  restoreMessages: (key: string, entryIds: string[]) => Promise<void>;
  /**
   * Slims the context through the bridge (ADR-040), keeping the most recent
   * `keep` turns, and reads the branch again. Resolves false when nothing was
   * sent because the chat is busy; a refusal from the bridge arrives as a
   * notice.
   */
  slimContext: (key: string, keep: number) => Promise<boolean>;
  /** Resolves false without a live pi process; nothing is renamed then. */
  rename: (key: string, name: string) => Promise<boolean>;
  refreshModels: (key: string) => Promise<void>;
  refreshAllModels: () => Promise<void>;
  /**
   * Switches the session's model and saves it as the default for new chats.
   * When pi reports another model, the default is not saved: by default a
   * toast says so; with `strict` it throws instead, for a caller that must
   * not go on (plan review).
   */
  chooseModel: (key: string, model: Model, strict?: boolean) => Promise<void>;
  chooseThinking: (key: string, level: string) => Promise<void>;
  setAutoCompaction: (key: string, enabled: boolean) => Promise<void>;
  togglePlan: (key: string) => Promise<void>;
  /**
   * Approves the plan reply `entryId`: the bridge turns plan mode off and
   * starts the plan's run, or warns when that reply is no longer the plan.
   * A review's edited plan and notes go with the approval as a new message.
   * A review's model is switched first, as in the model picker; when pi does
   * not confirm it, this throws and nothing is approved.
   */
  approvePlan: (
    key: string,
    entryId: string,
    review?: PlanReview & { model?: Pick<Model, "provider" | "id"> },
  ) => Promise<void>;
  /** Switches a live session's permission mode; the bridge saves it in the session. */
  setPermissionMode: (key: string, mode: PermissionPolicy) => Promise<void>;
  applyEvent: (ev: Event) => void;
  items: (key: string) => ChatItem[];
  activeSession: () => ChatSession | null;
};

const now = () => Date.now();
let nextProvisionalSession = 0;
let nextStartToken = 0;

const DRAFT_PREFIX = "brandy-agent:draft:";
const LAST_SESSION = "brandy-agent:last-session";
const OPEN_SESSIONS = "brandy-agent:open-sessions";

// Session ids are unique per pi process. Once a session is closed, late
// events are dropped instead of piling up in `orphan`.
const closedSessions = new Set<string>();

// Events for an unknown id are buffered only while a start is in flight: the
// page learns a new session's id when `startSession` returns, and pi may emit
// events before that. Events for any other id (for example a pi session still
// running from before a window reload) are dropped.
let pendingStarts = 0;
const MAX_EARLY_EVENTS = 256;
// How many events past MAX_EARLY_EVENTS were dropped, per id.
const droppedEarly = new Map<string, number>();

// History reads in flight by session key. Closing or replacing the session
// aborts them, which cancels the Go read.
const historyReads = new Map<string, Set<AbortController>>();
const modelRefreshes = new Map<string, number>();
const contextReads = new Map<string, AbortController>();
const statsRequests = new Map<string, object>();

function invalidateContext(key: string) {
  contextReads.get(key)?.abort();
  contextReads.delete(key);
}

function trackRead(key: string): AbortController {
  const controller = new AbortController();
  let reads = historyReads.get(key);
  if (!reads) historyReads.set(key, (reads = new Set()));
  reads.add(controller);
  return controller;
}

function untrackRead(key: string, controller: AbortController) {
  const reads = historyReads.get(key);
  reads?.delete(controller);
  if (reads?.size === 0) historyReads.delete(key);
}

function abortReads(key: string) {
  modelRefreshes.delete(key);
  invalidateContext(key);
  statsRequests.delete(key);
  for (const controller of historyReads.get(key) ?? []) controller.abort();
  historyReads.delete(key);
}

function sameCursor(a: Cursor | undefined, b: Cursor): boolean {
  return a?.before === b.before && a.offset === b.offset && a.header === b.header;
}

/**
 * The history after the newest page is read again. When the page starts at
 * an entry already loaded, the earlier pages stay and the page replaces what
 * follows that entry, so the view does not jump; `earlier` keeps the cursor
 * of the oldest loaded page. Otherwise the page replaces the history: the
 * leaf moved to another branch, or more than a page was written since.
 */
function withNewestPage(
  cur: ChatSession,
  tr: Transcript,
): Pick<ChatSession, "entries" | "earlier" | "todoSnapshot"> {
  const first = tr.entries[0];
  const at = first ? cur.entries.findIndex((entry) => entry.id === first.id) : -1;
  if (at < 0) return { entries: tr.entries, earlier: tr.earlier, todoSnapshot: tr.todoSnapshot };
  return {
    entries: [...cur.entries.slice(0, at), ...tr.entries],
    earlier: cur.earlier,
    todoSnapshot: tr.todoSnapshot,
  };
}

function releaseStart() {
  pendingStarts--;
  if (pendingStarts > 0) return;
  // Adopted sessions already took their events; what is left belongs to ids
  // this page never started.
  droppedEarly.clear();
  useChat.setState((state) => (Object.keys(state.orphan).length ? { orphan: {} } : state));
}

/**
 * Takes the count of early events dropped for a session being adopted. The
 * count goes on the session, which then shows a notice: what was lost cannot
 * be read back from pi.
 */
function takeDroppedEarly(appId: string): number | undefined {
  const dropped = droppedEarly.get(appId);
  droppedEarly.delete(appId);
  return dropped;
}

function warnDroppedEarly(appId: string, dropped: number | undefined) {
  if (!dropped) return;
  console.warn(
    `[session-events] dropped ${dropped} events of session ${appId} that arrived before it started (the page keeps ${MAX_EARLY_EVENTS})`,
  );
}

function withoutOrphan(orphan: Record<string, Event[]>, appId: string): Record<string, Event[]> {
  const next = { ...orphan };
  delete next[appId];
  return next;
}

function draftKey(session: ChatSession): string {
  return DRAFT_PREFIX + (session.path || session.appId || session.key);
}

function loadDraft(session: ChatSession): string {
  try {
    return localStorage.getItem(draftKey(session)) ?? "";
  } catch {
    return "";
  }
}

function saveDraft(session: ChatSession, text: string) {
  try {
    if (text.trim()) localStorage.setItem(draftKey(session), text.slice(0, 200_000));
    else localStorage.removeItem(draftKey(session));
  } catch {
    // Drafts are a convenience; a full quota must not break sending.
  }
}

function emptySession(input: {
  key: string;
  cwd: string;
  firstMessage?: string;
  path?: string;
}): ChatSession {
  const session: ChatSession = {
    key: input.key,
    cwd: input.cwd,
    name: "",
    firstMessage: input.firstMessage ?? "",
    path: input.path,
    entries: [],
    live: null,
    runs: {},
    streaming: false,
    compacting: false,
    status: "loading",
    draft: "",
    models: [],
    thinkingLevels: [],
    autoCompaction: true,
    commands: [],
    queues: { steering: [], followUp: [] },
    attachments: [],
    dialogs: [],
    statuses: {},
    widgets: {},
    startedAt: now(),
  };
  session.draft = loadDraft(session);
  return session;
}

export const useChat = create<Store>((set, get) => ({
  sessions: {},
  activeKey: null,
  orphan: {},
  blankDraft: { text: "", attachments: [] },
  setBlankDraft: (next) =>
    set((state) => ({
      blankDraft: typeof next === "function" ? next(state.blankDraft) : next,
    })),
  blankMode: undefined,
  setBlankMode: (mode) => set({ blankMode: mode }),

  setActive: (key) => {
    // A dormant chat has no pi to show; only openSummary starts and shows it.
    if (key && get().sessions[key]?.status === "dormant") return;
    set({ activeKey: key });
  },

  restoreDormant(chats) {
    set((state) => {
      const open = new Set(Object.values(state.sessions).map((s) => s.path));
      const sessions = { ...state.sessions };
      for (const { path, title, cwd } of chats) {
        const key = `path:${path}`;
        if (open.has(path) || sessions[key]) continue;
        open.add(path);
        sessions[key] = {
          ...emptySession({ key, cwd, firstMessage: title, path }),
          status: "dormant",
          persisted: true,
        };
      }
      return { sessions };
    });
  },

  async openSummary({ path, title, cwd }) {
    const existing = Object.values(get().sessions).find((s) => s.path === path);
    if (existing && existing.status !== "dormant") {
      set({ activeKey: existing.key });
      return;
    }
    // A dormant chat starts under its own key, so it keeps its place in the list.
    const tempKey = existing?.key ?? `path:${path}`;
    if (!existing && get().sessions[tempKey]) {
      set({ activeKey: tempKey });
      return;
    }
    const token = ++nextStartToken;
    set((state) => ({
      sessions: {
        ...state.sessions,
        [tempKey]: {
          // The list title stands in for the title until the transcript is read.
          ...emptySession({ key: tempKey, cwd, firstMessage: title, path }),
          status: "loading",
          persisted: true,
          startToken: token,
        },
      },
      activeKey: tempKey,
    }));

    // Fast transcript first; pi starts in parallel.
    const read = trackRead(tempKey);
    const readPromise = api
      .readSession(path, read.signal)
      .catch(() => null)
      .finally(() => untrackRead(tempKey, read));
    pendingStarts++;
    const startPromise = api.startSession({ path, cwd });
    void readPromise.then((tr) => {
      if (!tr) return;
      set((state) => {
        const s = state.sessions[tempKey];
        if (s?.startToken !== token) return state;
        return {
          sessions: {
            ...state.sessions,
            [tempKey]: {
              ...s,
              entries: tr.entries,
              name: tr.name,
              firstMessage: tr.firstMessage,
              context: tr.context,
              earlier: tr.earlier,
              todoSnapshot: tr.todoSnapshot,
            },
          },
        };
      });
    });

    try {
      const info = await startPromise;
      const transcript = await readPromise;
      let kept = false;
      const dropped = takeDroppedEarly(info.id);
      set((state) => {
        const s = state.sessions[tempKey];
        if (s?.startToken !== token) return state;
        kept = true;
        const session: ChatSession = {
          ...s,
          entries: s.entries.length > 0 ? s.entries : (transcript?.entries ?? []),
          key: info.id,
          appId: info.id,
          path: info.file || path,
          // pi's answer is authoritative, also when the session is unnamed.
          name: info.name,
          firstMessage: transcript ? transcript.firstMessage : s.firstMessage,
          context: s.context ?? transcript?.context,
          earlier: s.entries.length > 0 ? s.earlier : transcript?.earlier,
          todoSnapshot: s.entries.length > 0 ? s.todoSnapshot : transcript?.todoSnapshot,
          // An earlier page read under the provisional key is aborted below.
          loadingEarlier: undefined,
          draft: s.draft || loadDraft({ ...s, path: info.file || path }),
          model: info.model,
          thinking: info.thinkingLevel,
          autoCompaction: info.autoCompaction,
          models: s.models,
          thinkingLevels: s.thinkingLevels,
          streaming: info.streaming,
          compacting: info.compacting,
          // A compaction outside a run can only be pi's manual one.
          compactionBlocksPrompt: (info.compacting && !info.streaming) || undefined,
          status: "ready",
          startToken: undefined,
          droppedEarlyEvents: dropped,
        };
        // The live key takes the provisional key's place in the open list.
        const next: Record<string, ChatSession> = {};
        for (const [key, value] of Object.entries(state.sessions)) {
          if (key === tempKey) next[info.id] = session;
          else if (key !== info.id) next[key] = value;
        }
        // Replay events emitted before the app id was known.
        for (const ev of state.orphan[info.id] ?? []) queueMicrotask(() => get().applyEvent(ev));
        return {
          sessions: next,
          activeKey: state.activeKey === tempKey ? info.id : state.activeKey,
          orphan: withoutOrphan(state.orphan, info.id),
        };
      });
      abortReads(tempKey);
      if (!kept) {
        closeLateStart(info.id);
        return;
      }
      warnDroppedEarly(info.id, dropped);
      void loadModelData(set, info.id);
      void refreshStats(set, info.id, info.id);
      void api.getCommands(info.id).then((raw) => {
        const commands = (raw as { commands?: CommandInfo[] } | null)?.commands ?? [];
        set((state) => {
          const s = state.sessions[info.id];
          if (!s) return state;
          return { sessions: { ...state.sessions, [info.id]: { ...s, commands } } };
        });
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set((state) => {
        const s = state.sessions[tempKey];
        if (s?.startToken !== token) return state;
        return {
          sessions: {
            ...state.sessions,
            [tempKey]: { ...s, status: "error", error: message },
          },
        };
      });
    } finally {
      releaseStart();
    }
  },

  async startNew({ cwd, companionId, draft, attachments, permissionMode }) {
    if (companionId) {
      const { sessions, activeKey } = get();
      const candidates = Object.values(sessions).filter(
        (s) =>
          s.cwd === cwd &&
          s.companionId === companionId &&
          (s.status === "loading" || s.status === "ready") &&
          !s.persisted &&
          !s.hasSubmitted &&
          !s.submitting &&
          !s.replacement &&
          !s.streaming &&
          !s.live &&
          !s.firstMessage &&
          s.entries.length === 0 &&
          (!s.appId || !closedSessions.has(s.appId)),
      );
      const existing = candidates.find((s) => s.key === activeKey) ?? candidates[0];
      if (existing) {
        set({ activeKey: existing.key });
        // A loading placeholder has no live id to return yet.
        return existing.appId;
      }
    }
    const tempKey = `new:${++nextProvisionalSession}`;
    set((state) => ({
      sessions: {
        ...state.sessions,
        [tempKey]: {
          ...emptySession({ key: tempKey, cwd }),
          companionId,
          requestedMode: permissionMode,
          draft: draft ?? "",
          attachments: attachments ?? [],
          status: "loading",
        },
      },
      activeKey: tempKey,
    }));
    pendingStarts++;
    try {
      const info = await api.startSession({ cwd, companionId, permissionMode });
      let kept = false;
      const dropped = takeDroppedEarly(info.id);
      set((state) => {
        const s = state.sessions[tempKey];
        if (!s) return state;
        kept = true;
        const next = { ...state.sessions };
        delete next[tempKey];
        next[info.id] = {
          ...s,
          key: info.id,
          appId: info.id,
          path: info.file,
          name: info.name,
          draft: draft !== undefined ? s.draft : s.draft || loadDraft({ ...s, path: info.file }),
          model: info.model,
          thinking: info.thinkingLevel,
          autoCompaction: info.autoCompaction,
          models: s.models,
          thinkingLevels: s.thinkingLevels,
          streaming: info.streaming,
          compacting: info.compacting,
          compactionBlocksPrompt: (info.compacting && !info.streaming) || undefined,
          status: "ready",
          droppedEarlyEvents: dropped,
        };
        for (const ev of state.orphan[info.id] ?? []) queueMicrotask(() => get().applyEvent(ev));
        return {
          sessions: next,
          activeKey: state.activeKey === tempKey ? info.id : state.activeKey,
          orphan: withoutOrphan(state.orphan, info.id),
        };
      });
      if (!kept) {
        closeLateStart(info.id);
        return;
      }
      warnDroppedEarly(info.id, dropped);
      if (draft) {
        const started = get().sessions[info.id];
        if (started) saveDraft(started, started.draft);
      }
      void loadModelData(set, info.id);
      void refreshStats(set, info.id, info.id);
      void api.getCommands(info.id).then((raw) => {
        const commands = (raw as { commands?: CommandInfo[] } | null)?.commands ?? [];
        set((state) => {
          const s = state.sessions[info.id];
          if (!s) return state;
          return { sessions: { ...state.sessions, [info.id]: { ...s, commands } } };
        });
      });
      return info.id;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set((state) => {
        const s = state.sessions[tempKey];
        if (!s) return state;
        if (draft !== undefined) {
          const sessions = { ...state.sessions };
          delete sessions[tempKey];
          return { sessions, activeKey: state.activeKey === tempKey ? null : state.activeKey };
        }
        return {
          sessions: {
            ...state.sessions,
            [tempKey]: { ...s, companionId: undefined, status: "error", error: message },
          },
        };
      });
      if (draft !== undefined) toast.error(message);
    } finally {
      releaseStart();
    }
  },

  async close(key) {
    const s = get().sessions[key];
    if (!s) return;
    abortReads(key);
    if (s.appId) {
      closedSessions.add(s.appId);
      await api.closeSession(s.appId).catch(() => {});
    }
    const removed = get().sessions[key];
    set((state) => {
      const next = { ...state.sessions };
      delete next[key];
      const orphan = s.appId ? withoutOrphan(state.orphan, s.appId) : state.orphan;
      // Decide here, after the awaited close: the user may have switched chats.
      // A dormant chat is not shown in its place: it would start pi.
      const activeKey =
        state.activeKey === key
          ? (Object.values(next).find((other) => other.status !== "dormant")?.key ?? null)
          : state.activeKey;
      return { sessions: next, activeKey, orphan };
    });
    // The selection subscriber may already have recorded a different file.
    try {
      if (removed?.path && localStorage.getItem(LAST_SESSION) === removed.path) {
        localStorage.removeItem(LAST_SESSION);
      }
    } catch {
      // The last session is a convenience; storage failures are ignored.
    }
  },

  async send(key, text, behavior) {
    const s = get().sessions[key];
    if (!s?.appId || s.status !== "ready" || s.submitting || s.replacement) return;
    const imageFiles = s.attachments.filter((a) => a.kind === "image" && a.data);
    const images = imageFiles.map((a) => ({ type: "image", data: a.data!, mimeType: a.mimeType }));
    const textFiles = s.attachments.filter((a) => a.kind === "text" && a.text !== undefined);
    if (!text.trim() && images.length === 0 && textFiles.length === 0) return;
    const message =
      text + textFiles.map((a) => `\n\n<file name="${a.name}">\n${a.text}\n</file>`).join("");
    set((state) => ({
      sessions: {
        ...state.sessions,
        [key]: { ...s, hasSubmitted: true, submitting: true, error: undefined },
      },
    }));

    // pi refuses a prompt during a compaction the user started, which runs
    // outside a run (ADR-046 keeps ADR-038's hold), and during a tree
    // navigation; the message is held until it ends, as pi itself delivers a
    // message queued during its own compaction. A prompt pi refused because
    // such an operation started meanwhile is held the same way.
    let failure: string | undefined;
    // After a refusal: how many of these operations had ended when the
    // prompt was sent.
    let refusedAfter: number | undefined;
    for (;;) {
      if (refusedAfter !== undefined || blocksPrompt(get().sessions[key], s.appId)) {
        if (!(await holdForCompaction(key, s.appId, refusedAfter))) {
          set((state) => {
            const cur = state.sessions[key];
            if (!cur || cur.appId !== s.appId) return state;
            return { sessions: { ...state.sessions, [key]: { ...cur, submitting: false } } };
          });
          return;
        }
      }
      failure = undefined;
      const ended = get().sessions[key]?.blocksEnded ?? 0;
      try {
        await api.prompt({
          sessionId: s.appId,
          message,
          images: images.length ? images : undefined,
          // pi can be busy before it broadcasts agent_start, and ignores this when idle.
          behavior: behavior ?? "steer",
        });
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err);
      }
      refusedAfter = failure?.includes(COMPACTION_REFUSED) ? ended : undefined;
      if (refusedAfter === undefined) break;
    }
    set((state) => {
      const cur = state.sessions[key];
      if (!cur || cur.appId !== s.appId) return state;
      if (failure !== undefined) {
        return {
          sessions: { ...state.sessions, [key]: { ...cur, submitting: false, error: failure } },
        };
      }
      const draft = cur.draftRevision === s.draftRevision && cur.draft === text ? "" : cur.draft;
      const attachments = cur.attachments.filter(
        (a) => !imageFiles.includes(a) && !textFiles.includes(a),
      );
      if (draft !== cur.draft) saveDraft(cur, draft);
      return {
        sessions: { ...state.sessions, [key]: { ...cur, submitting: false, draft, attachments } },
      };
    });
  },

  async stop(key) {
    const s = get().sessions[key];
    if (!s?.appId) return;
    // pi's abort also ends a running retry attempt with "Retry cancelled",
    // so Stop marks the cancel during the wait and during the attempt.
    if (s.retry) markRetryCancelling(key, s.appId, true);
    // The local queue can lag a prompt pi has just queued, so clear_queue is
    // sent whenever pi is streaming. The abort is sent even if it fails.
    if (s.streaming) await takeQueued(key, s.appId);
    await api.abortSession(s.appId).catch(() => {});
  },

  async takeQueue(key) {
    const s = get().sessions[key];
    if (!s?.appId) return;
    await takeQueued(key, s.appId);
  },

  async compact(key, focus = "") {
    const s = get().sessions[key];
    const appId = s?.appId;
    if (!appId) return "no-session";
    try {
      await api.compactSession(appId, focus);
    } catch (err) {
      const text = errorText(err);
      if (text.startsWith(COMPACT_REJECTED)) return "reported";
      if (text.startsWith(COMPACT_TIMED_OUT)) return "timeout";
      throw err;
    }
    set((state) => {
      const cur = state.sessions[key];
      if (cur?.appId !== appId) return state;
      const cleared = cur.errorSource ? { error: undefined, errorSource: undefined } : {};
      return {
        sessions: {
          ...state.sessions,
          [key]: { ...cur, ...cleared, stats: withUnknownContextUsage(cur.stats) },
        },
      };
    });
    void refreshStats(set, key, appId);
    return "compacted";
  },

  dismissError(key) {
    set((state) => {
      const cur = state.sessions[key];
      if (!cur?.error) return state;
      return {
        sessions: {
          ...state.sessions,
          [key]: { ...cur, error: undefined, errorSource: undefined },
        },
      };
    });
  },

  cancelHeld(key) {
    set((state) => {
      const cur = state.sessions[key];
      if (!cur?.held) return state;
      return { sessions: { ...state.sessions, [key]: { ...cur, held: undefined } } };
    });
  },

  async abortRetry(key) {
    const s = get().sessions[key];
    // pi's abort_retry only cancels the wait before an attempt; once the
    // attempt runs it is ignored, so nothing is marked then.
    if (!s?.appId || !retryWaiting(s)) return;
    markRetryCancelling(key, s.appId, true);
    try {
      await api.abortRetry(s.appId);
    } catch (err) {
      markRetryCancelling(key, s.appId, false);
      toast.error(err instanceof Error ? err.message : String(err));
    }
  },

  setDraft(key, draft) {
    set((state) => {
      const s = state.sessions[key];
      if (!s) return state;
      saveDraft(s, draft);
      return {
        sessions: {
          ...state.sessions,
          [key]: { ...s, draft, draftRevision: (s.draftRevision ?? 0) + 1 },
        },
      };
    });
  },

  addAttachment(key, attachment) {
    // A file read that finishes after Send put the message on hold would
    // stay in the composer, unsent; the held message is read only.
    if (get().sessions[key]?.held) {
      toast(t("The message is waiting to send. Press Esc to change it, then attach."));
      return;
    }
    set((state) => {
      const s = state.sessions[key];
      if (!s) return state;
      if (s.attachments.some((a) => a.id === attachment.id)) return state;
      return {
        sessions: {
          ...state.sessions,
          [key]: { ...s, attachments: [...s.attachments, attachment] },
        },
      };
    });
  },

  removeAttachment(key, id) {
    set((state) => {
      const s = state.sessions[key];
      if (!s) return state;
      return {
        sessions: {
          ...state.sessions,
          [key]: { ...s, attachments: s.attachments.filter((a) => a.id !== id) },
        },
      };
    });
  },

  async refreshTranscript(key, leafId) {
    const s = get().sessions[key];
    if (!s?.path) return;
    invalidateContext(key);
    let tr: Transcript;
    const read = trackRead(key);
    try {
      tr = await api.readSessionAt(s.path, leafId ?? "", read.signal);
    } catch (error) {
      // The session closed or was replaced.
      if (read.signal.aborted) return;
      if (!errorText(error).includes(LEAF_NOT_FOUND)) throw error;
      // pi has moved to an entry it has not written; keep the shown history.
      throw new Error(
        t(
          "Moved in pi, but that point is not in the session file yet. The shown history is unchanged.",
        ),
        { cause: error },
      );
    } finally {
      untrackRead(key, read);
    }
    set((state) => {
      const cur = state.sessions[key];
      if (!cur || cur.path !== s.path || read.signal.aborted) return state;
      invalidateContext(key);
      return {
        sessions: {
          ...state.sessions,
          [key]: { ...cur, ...withNewestPage(cur, tr), context: tr.context },
        },
      };
    });
  },

  async loadEarlier(key) {
    const s = get().sessions[key];
    const cursor = s?.earlier;
    if (!s?.path || !cursor || s.loadingEarlier) return;
    const path = s.path;
    const read = trackRead(key);
    const update = (change: (cur: ChatSession) => Partial<ChatSession>) =>
      set((state) => {
        const cur = state.sessions[key];
        if (!cur) return state;
        return { sessions: { ...state.sessions, [key]: { ...cur, ...change(cur) } } };
      });
    update(() => ({ loadingEarlier: true }));
    let page: Page;
    try {
      page = await api.readSessionEarlier(path, cursor, read.signal);
    } catch (error) {
      untrackRead(key, read);
      update(() => ({ loadingEarlier: false }));
      if (read.signal.aborted) return;
      if (errorText(error).includes(HISTORY_CHANGED)) await readNewestAgain(key, path);
      else toast.error(t("Could not load earlier messages"), { description: errorText(error) });
      return;
    }
    untrackRead(key, read);
    // A re-read that replaced the history, or a replaced session, made the
    // page stale; the entries it would prepend are gone or already shown.
    update((cur) =>
      cur.path === path && sameCursor(cur.earlier, cursor)
        ? {
            entries: [...page.entries, ...cur.entries],
            earlier: page.earlier,
            loadingEarlier: false,
          }
        : { loadingEarlier: false },
    );
  },

  async refreshContext(key) {
    const s = get().sessions[key];
    if (!s?.path) return;
    invalidateContext(key);
    const read = trackRead(key);
    contextReads.set(key, read);
    try {
      const raw = s.appId ? ((await api.getEntries(s.appId)) as { leafId?: string } | null) : null;
      if (read.signal.aborted) return;
      const tr = await api.readSessionAt(s.path, raw?.leafId ?? "", read.signal);
      if (read.signal.aborted || !tr.context) return;
      set((state) => {
        const cur = state.sessions[key];
        if (!cur || cur.path !== s.path || cur.appId !== s.appId) return state;
        return { sessions: { ...state.sessions, [key]: { ...cur, context: tr.context } } };
      });
    } catch {
      // Context details are best-effort display metadata.
    } finally {
      untrackRead(key, read);
      if (contextReads.get(key) === read) contextReads.delete(key);
    }
  },

  async fork(key, entryId) {
    let id = entryId;
    if (entryId.startsWith(LIVE_ENTRY_PREFIX)) {
      const resolved = await persistedEntryId(key, entryId);
      if (!resolved) {
        toast.error(t("This message is not saved yet. Try again in a moment."));
        return false;
      }
      id = resolved;
    }
    return replaceSession(key, (appId) => api.forkSession(appId, id));
  },

  async clone(key) {
    return replaceSession(key, (appId) => api.cloneSession(appId));
  },

  async navigateTree(key, entryId, summarize) {
    const s = get().sessions[key];
    if (!s?.appId) return;
    const appId = s.appId;
    // pi refuses a prompt while it moves the leaf and sends no event that
    // says so; send holds a message until the new branch is shown.
    const setNavigating = (on: boolean) =>
      set((state) => {
        const cur = state.sessions[key];
        if (cur?.appId !== appId) return state;
        const ended = on ? {} : { blocksEnded: (cur.blocksEnded ?? 0) + 1 };
        return {
          sessions: { ...state.sessions, [key]: { ...cur, navigating: on || undefined, ...ended } },
        };
      });
    setNavigating(true);
    try {
      await api.navigateTree(appId, entryId, summarize);
      const cur = get().sessions[key];
      if (cur?.appId === appId && cur.path === s.path) {
        invalidateContext(key);
        statsRequests.delete(key);
      }
      try {
        const raw = (await api.getEntries(appId)) as { leafId?: string } | null;
        await get().refreshTranscript(key, raw?.leafId ?? "");
      } finally {
        const latest = get().sessions[key];
        if (latest?.appId === appId && latest.path === s.path) void refreshStats(set, key, appId);
      }
    } finally {
      setNavigating(false);
    }
  },

  async deleteMessages(key, entryId) {
    const s = get().sessions[key];
    if (!s?.appId || !canEditMessages(s)) return false;
    let id = entryId;
    if (entryId.startsWith(LIVE_ENTRY_PREFIX)) {
      const resolved = await persistedEntryId(key, entryId);
      if (!resolved) {
        toast.error(t("This message is not saved yet. Try again in a moment."));
        return false;
      }
      id = resolved;
    }
    await editMessages(get, set, key, s.appId, () => api.deleteMessages(s.appId!, id));
    return true;
  },

  async restoreMessages(key, entryIds) {
    const s = get().sessions[key];
    if (!s?.appId || !canEditMessages(s) || entryIds.length === 0) return;
    await editMessages(get, set, key, s.appId, () => api.restoreMessages(s.appId!, entryIds));
  },

  async slimContext(key, keep) {
    const s = get().sessions[key];
    if (!s?.appId || !canEditMessages(s)) return false;
    await editMessages(get, set, key, s.appId, () => api.slimContext(s.appId!, keep));
    return true;
  },

  async rename(key, name) {
    const s = get().sessions[key];
    if (!s?.appId || !name.trim()) return false;
    await api.setName(s.appId, name.trim());
    set((state) => {
      const cur = state.sessions[key];
      if (!cur) return state;
      return { sessions: { ...state.sessions, [key]: { ...cur, name: name.trim() } } };
    });
    return true;
  },

  async respondDialog(key, dialogId, response) {
    const s = get().sessions[key];
    if (!s?.appId) return;
    const dialog = s.dialogs.find((d) => d.id === dialogId);
    if (!dialog) return;
    try {
      await api.respondUI(s.appId, { id: dialogId, ...response });
      set((state) => {
        const cur = state.sessions[key];
        if (!cur) return state;
        return {
          sessions: {
            ...state.sessions,
            [key]: { ...cur, dialogs: cur.dialogs.filter((d) => d.id !== dialogId) },
          },
        };
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  },

  dismissDialog(key, dialogId) {
    set((state) => {
      const cur = state.sessions[key];
      if (!cur) return state;
      const dialogs = cur.dialogs.filter((d) => d.id !== dialogId);
      if (dialogs.length === cur.dialogs.length) return state;
      return { sessions: { ...state.sessions, [key]: { ...cur, dialogs } } };
    });
  },

  async refreshModels(key) {
    const s = get().sessions[key];
    if (!s?.appId || s.status === "exited") return;
    const appId = s.appId;
    const seq = (modelRefreshes.get(key) ?? 0) + 1;
    modelRefreshes.set(key, seq);
    const rawModels = await api.refreshModels(appId);
    const models = Array.isArray(rawModels) ? rawModels : [];
    const after = get().sessions[key];
    if (
      !after ||
      after.appId !== appId ||
      after.status === "exited" ||
      modelRefreshes.get(key) !== seq
    ) {
      return;
    }
    const rawLevels = await api.getThinkingLevels(appId).catch(() => after.thinkingLevels);
    const levels = Array.isArray(rawLevels) ? rawLevels : after.thinkingLevels;
    set((state) => {
      const cur = state.sessions[key];
      if (!cur || cur.appId !== appId || cur.status === "exited") return state;
      if (modelRefreshes.get(key) !== seq) return state;
      const matched = cur.model
        ? models.find((m) => m.provider === cur.model!.provider && m.id === cur.model!.id)
        : undefined;
      return {
        sessions: {
          ...state.sessions,
          [key]: { ...cur, model: matched ?? cur.model, models, thinkingLevels: levels },
        },
      };
    });
  },

  async refreshAllModels() {
    const keys = Object.values(get().sessions)
      .filter((s) => Boolean(s.appId && s.status === "ready" && !s.replacement))
      .map((s) => s.key);
    await Promise.allSettled(keys.map((key) => get().refreshModels(key)));
  },

  async chooseModel(key, model, strict = false) {
    const s = get().sessions[key];
    if (!s?.appId) return;
    const next = await api.setModel(s.appId, model.provider, model.id);
    set((state) => {
      const cur = state.sessions[key];
      if (!cur) return state;
      return { sessions: { ...state.sessions, [key]: { ...cur, model: next } } };
    });
    const confirmed = next.provider === model.provider && next.id === model.id;
    if (confirmed || !strict) {
      try {
        if (!confirmed) throw new Error(t("The selected model was not confirmed"));
        await api.piConfigSetDefaultModel(next.provider, next.id);
      } catch (err) {
        toast.error(t("Could not remember the default model"), { description: errorText(err) });
      }
    }
    const levels = await api.getThinkingLevels(s.appId).catch(() => []);
    set((state) => {
      const cur = state.sessions[key];
      if (!cur) return state;
      return { sessions: { ...state.sessions, [key]: { ...cur, thinkingLevels: levels } } };
    });
    if (!confirmed && strict) throw new Error(t("The selected model was not confirmed"));
  },

  async chooseThinking(key, level) {
    const s = get().sessions[key];
    if (!s?.appId) return;
    // pi sends nothing for "off" on an OpenAI-compatible endpoint it does not
    // know, so a model that thinks by default keeps thinking. Go first finds
    // and records the request field that turns it off (ADR-032).
    const model = s.model;
    if (level === "off" && model?.reasoning && model.api === "openai-completions") {
      const prep = await api.prepareThinkingOff(model.provider, model.id);
      if (prep.status === THINKING_OFF.problem) {
        toast.error(t("Couldn't check how to turn thinking off"), {
          description: thinkingOffProblemText(prep),
        });
        return;
      }
      if (prep.status !== THINKING_OFF.ready) {
        await get().refreshModels(key);
        // Other open sessions load models.json only on start or reload.
        void get().refreshAllModels();
      }
      if (prep.status === THINKING_OFF.unsupported) {
        toast.warning(t("This model can't turn thinking off"), {
          description: t(
            "It kept thinking whatever brandy asked, so Off is no longer offered for it.",
          ),
        });
        return;
      }
    }
    await api.setThinking(s.appId, level);
    set((state) => {
      const cur = state.sessions[key];
      if (!cur) return state;
      return { sessions: { ...state.sessions, [key]: { ...cur, thinking: level } } };
    });
  },

  async togglePlan(key) {
    const s = get().sessions[key];
    if (!s?.appId) return;
    const on = s.statuses[PLAN_STATUS] !== "plan";
    await api.prompt({ sessionId: s.appId, message: `/brandy-agent-plan ${on ? "on" : "off"}` });
  },

  async approvePlan(key, entryId, review = {}) {
    const s = get().sessions[key];
    if (!s?.appId) return;
    const { model, ...changes } = review;
    if (model && (model.provider !== s.model?.provider || model.id !== s.model?.id)) {
      const choice = s.models.find((m) => m.provider === model.provider && m.id === model.id);
      if (!choice) throw new Error(t("The selected model is not available"));
      await get().chooseModel(key, choice, true);
    }
    await api.prompt({ sessionId: s.appId, message: approveCommand(entryId, changes) });
  },

  async setPermissionMode(key, mode) {
    const s = get().sessions[key];
    if (!s?.appId) return;
    await api.prompt({ sessionId: s.appId, message: `/brandy-agent-permissions ${mode}` });
  },

  async setAutoCompaction(key, enabled) {
    const s = get().sessions[key];
    if (!s?.appId) return;
    await api.setAutoCompaction(s.appId, enabled);
    set((state) => {
      const cur = state.sessions[key];
      if (!cur) return state;
      return { sessions: { ...state.sessions, [key]: { ...cur, autoCompaction: enabled } } };
    });
  },

  applyEvent(ev) {
    if (closedSessions.has(ev.sessionId)) return;
    const state = get();
    let key = Object.keys(state.sessions).find((k) => state.sessions[k]?.appId === ev.sessionId);
    if (!key) {
      if (pendingStarts === 0) return;
      const early = state.orphan[ev.sessionId] ?? [];
      if (early.length >= MAX_EARLY_EVENTS) {
        droppedEarly.set(ev.sessionId, (droppedEarly.get(ev.sessionId) ?? 0) + 1);
        return;
      }
      set((s) => ({
        orphan: { ...s.orphan, [ev.sessionId]: [...(s.orphan[ev.sessionId] ?? []), ev] },
      }));
      return;
    }
    const cur = state.sessions[key];
    if (!cur) return;

    if (ev.kind === "status") {
      if (ev.status === "exited") {
        set((s) => ({
          sessions: { ...s.sessions, [key]: reduceExit(cur, ev.error) },
        }));
      } else if (ev.status === "ready" && cur.status !== "exited") {
        set((s) => ({
          sessions: { ...s.sessions, [key]: { ...cur, status: "ready" } },
        }));
      }
      return;
    }
    if (ev.kind === "text" || ev.kind === "thinking") {
      const live = updateLive(cur, ev.kind, ev.contentIndex ?? 0, ev.delta ?? "");
      set((s) => ({
        sessions: { ...s.sessions, [key]: { ...cur, live, streaming: true } },
      }));
      return;
    }
    if (ev.kind === "extension-ui") {
      const req = ev.raw as ExtensionUIRequest | undefined;
      if (!req || !req.id || !req.method) return;
      applyExtensionUI(key, cur, req);
      return;
    }
    if (ev.kind === "error") {
      set((s) => ({
        sessions: {
          ...s.sessions,
          [key]: { ...cur, error: ev.error || "pi error", errorSource: undefined },
        },
      }));
      return;
    }
    if (ev.kind !== "event" || !ev.raw) return;
    const event = ev.raw as PiEvent;
    const next = reduceEvent(cur, event);
    // An event that changes nothing must not notify subscribers.
    if (next !== cur) set((s) => ({ sessions: { ...s.sessions, [key]: next } }));
    if (event.type === "agent_settled" && cur.appId) {
      void refreshStats(set, key, cur.appId);
      if (next.rereadAfterRun) void rereadAfterRun(key);
    }
    // A manual compaction sends no agent_settled; an automatic one does later.
    if (event.type === "compaction_end" && event.result && cur.appId) {
      void refreshStats(set, key, cur.appId);
    }
  },

  items(key) {
    const s = get().sessions[key];
    if (!s) return [];
    return buildTranscript(s.entries, s.live, s.runs);
  },

  activeSession() {
    const { activeKey, sessions } = get();
    return activeKey ? (sessions[activeKey] ?? null) : null;
  },
}));

/**
 * Removes the stored composer draft of a session file, for example after the
 * file is deleted. Open sessions keep their in-memory draft until closed.
 */
export function discardDraft(path: string) {
  try {
    localStorage.removeItem(DRAFT_PREFIX + path);
  } catch {
    // Drafts are a convenience; storage failures are ignored.
  }
}

function blocksPrompt(s: ChatSession | undefined, appId: string): boolean {
  return (
    s?.appId === appId &&
    ((s.compacting && Boolean(s.compactionBlocksPrompt)) || Boolean(s.navigating))
  );
}

/**
 * Marks the chat's message held and resolves once nothing that makes pi
 * refuse prompts runs: true to send it, false when the user cancelled the
 * hold or the chat closed or exited.
 *
 * `refusedAfter` is set when pi has refused the prompt; it counts the
 * operations that had ended when the prompt was sent (`blocksEnded`). The
 * one that refused it ends after that, whether its start reached the page
 * before pi's answer, after it, or, for a compaction that failed at once,
 * together with its end. The hold waits for such an end; if it already came,
 * the prompt goes again at once. A further refusal holds it again, counted
 * from the new attempt, so each attempt follows an end the page has seen.
 */
function holdForCompaction(
  key: string,
  appId: string,
  refusedAfter: number | undefined,
): Promise<boolean> {
  const verdict = (cur: ChatSession | undefined): boolean | undefined => {
    if (cur?.appId !== appId || cur.status !== "ready") return false;
    if (blocksPrompt(cur, appId)) return undefined;
    if (refusedAfter !== undefined && (cur.blocksEnded ?? 0) <= refusedAfter) return undefined;
    return true;
  };
  const now = verdict(useChat.getState().sessions[key]);
  if (now !== undefined) return Promise.resolve(now);
  const setHeld = (held: true | undefined) =>
    useChat.setState((store) => {
      const cur = store.sessions[key];
      if (cur?.appId !== appId || cur.held === held) return store;
      return { sessions: { ...store.sessions, [key]: { ...cur, held } } };
    });
  setHeld(true);
  return new Promise((resolve) => {
    const unsubscribe = useChat.subscribe((store) => {
      const cur = store.sessions[key];
      const send = cur?.held ? verdict(cur) : false;
      if (send === undefined) return;
      unsubscribe();
      setHeld(undefined);
      resolve(send);
    });
  });
}

function retryWaiting(s: ChatSession): boolean {
  return s.retry !== undefined && s.retry.retryAt > Date.now();
}

function markRetryCancelling(key: string, appId: string, on: boolean) {
  useChat.setState((state) => {
    const cur = state.sessions[key];
    if (!cur || cur.appId !== appId) return state;
    if (on && !cur.retry) return state;
    return {
      sessions: { ...state.sessions, [key]: { ...cur, retryCancelling: on || undefined } },
    };
  });
}

/**
 * Takes every queued message back from pi and puts its text before the
 * current draft. pi returns text only: queued images and extension messages
 * are dropped.
 */
async function takeQueued(key: string, appId: string) {
  let queued: { steering: string[]; followUp: string[] };
  try {
    queued = await api.clearQueue(appId);
  } catch (err) {
    toast.error(t("Could not move queued messages to the composer"), {
      description: err instanceof Error ? err.message : String(err),
    });
    return;
  }
  const texts = [...queued.steering, ...queued.followUp].filter((text) => text.trim());
  const cur = useChat.getState().sessions[key];
  if (!cur || cur.appId !== appId) return;
  useChat.setState((state) => ({
    sessions: { ...state.sessions, [key]: { ...cur, queues: { steering: [], followUp: [] } } },
  }));
  if (texts.length === 0) return;
  const draft = [...texts, cur.draft].filter((text) => text.trim()).join("\n\n");
  useChat.getState().setDraft(key, draft);
  toast.info(t("Queued messages moved to the composer"));
}

let agentEvents: (() => void) | null = null;

/**
 * Subscribes the store to pi events once per page. It lives outside React so
 * events keep arriving while an error fallback replaces the App.
 */
export function startAgentEvents(): () => void {
  agentEvents ??= api.onAgentEvent((ev) => useChat.getState().applyEvent(ev));
  return agentEvents;
}

/**
 * Replaces the history with the newest page after pi rewrote the session
 * file (a migration on open) or the file was replaced, and says so. The
 * leaf is pi's current one, which tree navigation may have moved off the
 * file's last entry.
 */
async function readNewestAgain(key: string, path: string) {
  const read = trackRead(key);
  try {
    const appId = useChat.getState().sessions[key]?.appId;
    const raw = appId ? ((await api.getEntries(appId)) as { leafId?: string } | null) : null;
    const tr = await api.readSessionAt(path, raw?.leafId ?? "", read.signal);
    let replaced = false;
    useChat.setState((state) => {
      const cur = state.sessions[key];
      if (!cur || cur.path !== path) return state;
      replaced = true;
      return {
        sessions: {
          ...state.sessions,
          [key]: {
            ...cur,
            entries: tr.entries,
            earlier: tr.earlier,
            todoSnapshot: tr.todoSnapshot,
            context: tr.context,
          },
        },
      };
    });
    if (replaced) toast.info(t("The session file changed. Showing its latest messages."));
  } catch (error) {
    if (read.signal.aborted) return;
    toast.error(t("Could not load earlier messages"), { description: errorText(error) });
  } finally {
    untrackRead(key, read);
  }
}

// pi reuses the app id but reports the destination's companion before the
// fork/clone response returns its path. Commit the two together.
async function replaceSession(key: string, switchPi: (appId: string) => Promise<SessionInfo>) {
  const current = useChat.getState().sessions[key];
  if (!current?.appId || current.replacement || current.submitting) return false;
  abortReads(key);
  useChat.setState((state) => ({
    sessions: { ...state.sessions, [key]: { ...current, replacement: {} } },
  }));
  let read: AbortController | undefined;
  try {
    const info = await switchPi(current.appId);
    if (info.cancelled || info.rejected) {
      // pi kept the original session, so it stays usable.
      useChat.setState((state) => {
        const cur = state.sessions[key];
        if (!cur?.replacement) return state;
        return { sessions: { ...state.sessions, [key]: { ...cur, replacement: undefined } } };
      });
      // With the replacement cleared, the catch below only rethrows.
      if (info.rejected) throw new Error(info.rejected);
      return false;
    }
    let tr: Transcript | undefined;
    read = trackRead(key);
    try {
      tr = await api.readSession(info.file, read.signal);
    } finally {
      untrackRead(key, read);
      useChat.setState((state) => {
        const cur = state.sessions[key];
        if (!cur) return state;
        return {
          sessions: {
            ...state.sessions,
            [key]: {
              ...cur,
              path: info.file,
              name: info.name,
              firstMessage: tr?.firstMessage ?? "",
              model: info.model,
              entries: tr?.entries ?? [],
              context: tr?.context,
              earlier: tr?.earlier,
              todoSnapshot: tr?.todoSnapshot,
              loadingEarlier: undefined,
              live: null,
              streaming: info.streaming,
              persisted: true,
              companionId: cur.replacement?.companionId,
              replacement: undefined,
            },
          },
        };
      });
    }
    return true;
  } catch (error) {
    const cur = useChat.getState().sessions[key];
    if (cur?.replacement) {
      // A timeout leaves the RPC outcome unknown; later events from that pi
      // process must not attach to the original path.
      closeLateStart(current.appId);
      useChat.setState((state) => ({
        sessions: {
          ...state.sessions,
          [key]: {
            ...cur,
            replacement: undefined,
            appId: undefined,
            companionId: undefined,
            dialogs: [],
            status: "error",
            error: error instanceof Error ? error.message : String(error),
          },
        },
      }));
    }
    // The session closed during the read; nothing is left to report.
    if (read?.signal.aborted) return false;
    throw error;
  }
}

type PiEntries = {
  entries?: { id?: string; type?: string; message?: { role?: string; timestamp?: unknown } }[];
};

// Finds pi's entry for a live user message by the message timestamp, which pi
// stores unchanged with the entry.
async function persistedEntryId(key: string, liveId: string): Promise<string | undefined> {
  const s = useChat.getState().sessions[key];
  if (!s?.appId) return undefined;
  const live = s.entries.find((entry) => entry.id === liveId);
  const message = live?.message as { timestamp?: unknown; role?: unknown } | undefined;
  const timestamp = message?.timestamp;
  if (typeof timestamp !== "number") return undefined;
  const role = typeof message?.role === "string" ? message.role : "user";
  const raw = (await api.getEntries(s.appId)) as PiEntries | null;
  const match = (raw?.entries ?? []).findLast(
    (entry) =>
      entry.type === "message" &&
      entry.message?.role === role &&
      entry.message.timestamp === timestamp,
  );
  return match?.id;
}

/**
 * Messages can be deleted, restored, or slimmed only while pi is idle: the
 * bridge refuses during a run, and the entries of a run are still changing.
 */
export function canEditMessages(
  s: Pick<ChatSession, "appId" | "status" | "streaming" | "submitting" | "compacting" | "retry">,
): boolean {
  return (
    Boolean(s.appId) &&
    s.status === "ready" &&
    !s.streaming &&
    !s.submitting &&
    !s.compacting &&
    !s.retry
  );
}

/** Runs a delete, restore, or slim command, then reads the branch and the stats again. */
async function editMessages(
  get: () => Store,
  set: (fn: (state: Store) => Partial<Store>) => void,
  key: string,
  appId: string,
  run: () => Promise<void>,
): Promise<void> {
  await run();
  const s = get().sessions[key];
  if (s?.appId !== appId) return;
  invalidateContext(key);
  statsRequests.delete(key);
  try {
    const raw = (await api.getEntries(appId)) as { leafId?: string } | null;
    await get().refreshTranscript(key, raw?.leafId ?? "");
  } finally {
    const latest = get().sessions[key];
    if (latest?.appId === appId && latest.path === s.path) void refreshStats(set, key, appId);
  }
}

function applyExtensionUI(key: string, cur: ChatSession, req: ExtensionUIRequest) {
  if (req.method === "notify") {
    const text = localizeNotice(req.message ?? "");
    if (req.notifyType === "error") toast.error(text);
    else if (req.notifyType === "warning") toast.warning(text);
    else toast(text);
    return;
  }
  if (req.method === "setStatus") {
    if (req.statusKey === "brandy-agent:companion") {
      const companionId = req.statusText || undefined;
      if (cur.replacement || cur.companionId !== companionId) {
        const next = cur.replacement
          ? { ...cur, replacement: { companionId } }
          : { ...cur, companionId };
        useChat.setState((state) => ({ sessions: { ...state.sessions, [key]: next } }));
      }
      return;
    }
    const statuses = { ...cur.statuses };
    if (req.statusKey) {
      if (req.statusText) statuses[req.statusKey] = req.statusText;
      else delete statuses[req.statusKey];
    }
    useChat.setState((state) => ({
      sessions: { ...state.sessions, [key]: { ...cur, statuses } },
    }));
    return;
  }
  if (req.method === "setWidget") {
    const widgets = { ...cur.widgets };
    if (req.widgetKey) {
      if (req.widgetLines && req.widgetLines.length) widgets[req.widgetKey] = req.widgetLines;
      else delete widgets[req.widgetKey];
    }
    useChat.setState((state) => ({
      sessions: { ...state.sessions, [key]: { ...cur, widgets } },
    }));
    return;
  }
  if (req.method === "setTitle") {
    useChat.setState((state) => ({
      sessions: { ...state.sessions, [key]: { ...cur, extensionTitle: req.title } },
    }));
    return;
  }
  if (req.method === "set_editor_text") {
    useChat.getState().setDraft(key, req.text ?? "");
    return;
  }
  if (
    req.method === "select" ||
    req.method === "confirm" ||
    req.method === "input" ||
    req.method === "editor"
  ) {
    const dialog = req as ExtensionDialog;
    if (cur.dialogs.some((d) => d.id === dialog.id)) return;
    useChat.setState((state) => {
      const latest = state.sessions[key];
      if (!latest) return state;
      return {
        sessions: {
          ...state.sessions,
          [key]: { ...latest, dialogs: [...latest.dialogs, dialog] },
        },
      };
    });
  }
}

// Restore reopens the chat selected at quit. Only the active session's file
// path is recorded, and only once the file exists, so a blank new chat or a
// background chat never replaces it. The subscriber runs on every update; it
// returns early unless the selected file changed.
let selectedFile: string | undefined;
useChat.subscribe((state) => {
  const s = state.activeKey ? state.sessions[state.activeKey] : undefined;
  const file = s?.persisted ? s.path : undefined;
  if (file === selectedFile) return;
  selectedFile = file;
  if (!file) return;
  try {
    if (localStorage.getItem(LAST_SESSION) !== file) localStorage.setItem(LAST_SESSION, file);
  } catch {
    // The last session is a convenience; storage failures are ignored.
  }
});

// Restore also lists the saved chats that were open, in order (#32). The list
// is written only after restore has read the previous one, so the empty store
// of a starting page cannot replace it. It holds every open saved file,
// dormant ones included; explicit close removes a file, and a blank chat is
// not listed until its file exists.
let openFiles: string | undefined;
let trackingOpen = false;

function recordOpenSessions(state: { sessions: Record<string, ChatSession> }) {
  if (!trackingOpen) return;
  const files = JSON.stringify(
    Object.values(state.sessions)
      .filter((s) => s.persisted && s.path)
      .map((s) => s.path),
  );
  if (files === openFiles) return;
  openFiles = files;
  try {
    localStorage.setItem(OPEN_SESSIONS, files);
  } catch {
    // The open list is a convenience; storage failures are ignored.
  }
}

useChat.subscribe(recordOpenSessions);

/** The saved chats that were open when the previous page ended, in order. */
export function readOpenSessions(): string[] {
  const raw = localStorage.getItem(OPEN_SESSIONS);
  if (!raw) return [];
  try {
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list)
      ? list.filter((item): item is string => typeof item === "string" && item !== "")
      : [];
  } catch {
    return [];
  }
}

/** Starts recording the open list; restore calls it once it has read the old list. */
export function trackOpenSessions() {
  trackingOpen = true;
  recordOpenSessions(useChat.getState());
}

/** Test hook: forgets the recording state between tests. */
export function resetOpenSessionsTracking() {
  trackingOpen = false;
  openFiles = undefined;
}

// A start that finishes after the user closed the tab must not leave an
// invisible pi process or a growing orphan queue.
function closeLateStart(appId: string) {
  closedSessions.add(appId);
  droppedEarly.delete(appId);
  useChat.setState((state) => ({ orphan: withoutOrphan(state.orphan, appId) }));
  void api.closeSession(appId).catch(() => {});
}

/**
 * Reads the newest page again after a run in which pi edited the context of
 * an entry the page only has under a live id. The read is dropped when the
 * history changed while it ran, and the next settle reads again.
 */
async function rereadAfterRun(key: string) {
  const s = useChat.getState().sessions[key];
  if (!s?.path) return;
  const { path, entries } = s;
  const read = trackRead(key);
  let tr: Transcript;
  try {
    // pi appends on the active branch, so the file's last entry is the leaf.
    tr = await api.readSessionAt(path, "", read.signal);
  } catch (error) {
    if (!read.signal.aborted) {
      console.warn(`[context-edit] could not read ${path} again: ${errorText(error)}`);
    }
    return;
  } finally {
    untrackRead(key, read);
  }
  useChat.setState((state) => {
    const cur = state.sessions[key];
    if (!cur || cur.path !== path || read.signal.aborted) return state;
    if (cur.entries !== entries) return state;
    invalidateContext(key);
    return {
      sessions: {
        ...state.sessions,
        [key]: {
          ...cur,
          ...withNewestPage(cur, tr),
          context: tr.context,
          rereadAfterRun: undefined,
        },
      },
    };
  });
}

function refreshStats(
  set: (fn: (state: Store) => Partial<Store>) => void,
  key: string,
  appId: string,
) {
  const request = {};
  statsRequests.set(key, request);
  return api
    .getStats(appId)
    .then((raw) => {
      const stats = raw as SessionStats | null;
      if (!stats || statsRequests.get(key) !== request) return;
      set((state) => {
        const latest = state.sessions[key];
        if (latest?.appId !== appId) return state;
        return { sessions: { ...state.sessions, [key]: { ...latest, stats } } };
      });
    })
    .catch(() => {})
    .finally(() => {
      if (statsRequests.get(key) === request) statsRequests.delete(key);
    });
}

async function loadModelData(
  set: (fn: (state: Store) => Partial<Store>) => void,
  appId: string,
  key = appId,
) {
  const [rawModels, rawLevels] = await Promise.all([
    api.getModels(appId).catch(() => []),
    api.getThinkingLevels(appId).catch(() => []),
  ]);
  const models = Array.isArray(rawModels) ? rawModels : [];
  const levels = Array.isArray(rawLevels) ? rawLevels : [];
  set((state) => {
    const cur = state.sessions[key];
    if (!cur || cur.appId !== appId || cur.status === "exited") return state;
    return { sessions: { ...state.sessions, [key]: { ...cur, models, thinkingLevels: levels } } };
  });
}
