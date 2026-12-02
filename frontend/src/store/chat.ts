import { toast } from "../lib/toast";
import { create } from "zustand";

import type { ContextBreakdown, Entry, Event, Model, SessionInfo, Transcript } from "../mygo";
import { api } from "../lib/api";
import { APPROVAL_ENTRY } from "../lib/approval";
import type { PermissionPolicy } from "../lib/types";
import { t } from "../lib/i18n";
import { oneLineTitle, userText } from "../lib/session-title";
import {
  normalizeUsage,
  type Attachment,
  type CommandInfo,
  type ExtensionDialog,
  type ExtensionUIRequest,
  type ExtensionUIResponse,
  type PiEvent,
  type SessionStats,
} from "../lib/pi-types";
import {
  buildTranscript,
  type ChatItem,
  type LiveAssistant,
  type ToolRunView,
} from "../lib/transcript";

// Message of sessions.ErrLeafNotLoaded in internal/sessions.
const LEAF_NOT_LOADED = "session leaf is not in the history read";

export type SessionStatus = "loading" | "ready" | "error" | "exited";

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
  entries: Entry[];
  live: LiveAssistant | null;
  runs: Record<string, ToolRunView>;
  streaming: boolean;
  submitting?: boolean;
  compacting: boolean;
  status: SessionStatus;
  error?: string;
  model?: Model | null;
  models: Model[];
  thinking?: string;
  thinkingLevels: string[];
  autoCompaction: boolean;
  draft: string;
  draftRevision?: number;
  stats?: SessionStats;
  context?: ContextBreakdown;
  /** The transcript read stopped at the display limit; entries are its beginning. */
  truncated?: boolean;
  commands: CommandInfo[];
  queues: { steering: string[]; followUp: string[] };
  retry?: { attempt: number; maxAttempts: number; message?: string };
  attachments: Attachment[];
  dialogs: ExtensionDialog[];
  statuses: Record<string, string>;
  widgets: Record<string, string[]>;
  extensionTitle?: string;
  startedAt: number;
};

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
  setActive: (key: string | null) => void;
  openSummary: (input: { path: string; title: string; cwd: string }) => Promise<void>;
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
  stop: (key: string) => Promise<void>;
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
  refreshContext: (key: string) => Promise<void>;
  fork: (key: string, entryId: string) => Promise<boolean>;
  clone: (key: string) => Promise<boolean>;
  navigateTree: (key: string, entryId: string, summarize: boolean) => Promise<void>;
  /** Resolves false without a live pi process; nothing is renamed then. */
  rename: (key: string, name: string) => Promise<boolean>;
  refreshModels: (key: string) => Promise<void>;
  chooseModel: (key: string, model: Model) => Promise<void>;
  chooseThinking: (key: string, level: string) => Promise<void>;
  setAutoCompaction: (key: string, enabled: boolean) => Promise<void>;
  togglePlan: (key: string) => Promise<void>;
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

// Session ids are unique per pi process. Once a session is closed, late
// events are dropped instead of piling up in `orphan`.
const closedSessions = new Set<string>();

// Events for an unknown id are buffered only while a start is in flight: the
// page learns a new session's id when `startSession` returns, and pi may emit
// events before that. Events for any other id (for example a pi session still
// running from before a window reload) are dropped.
let pendingStarts = 0;
const MAX_EARLY_EVENTS = 256;

function releaseStart() {
  pendingStarts--;
  if (pendingStarts > 0) return;
  // Adopted sessions already took their events; what is left belongs to ids
  // this page never started.
  useChat.setState((state) => (Object.keys(state.orphan).length ? { orphan: {} } : state));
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

  setActive: (key) => set({ activeKey: key }),

  async openSummary({ path, title, cwd }) {
    const existing = Object.values(get().sessions).find((s) => s.path === path);
    if (existing) {
      set({ activeKey: existing.key });
      return;
    }
    const tempKey = `path:${path}`;
    if (get().sessions[tempKey]) {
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
    const readPromise = api.readSession(path).catch(() => null);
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
              truncated: tr.truncated,
            },
          },
        };
      });
    });

    try {
      const info = await startPromise;
      const transcript = await readPromise;
      let kept = false;
      set((state) => {
        const s = state.sessions[tempKey];
        if (s?.startToken !== token) return state;
        kept = true;
        const next: Record<string, ChatSession> = { ...state.sessions };
        delete next[tempKey];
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
          truncated: s.entries.length > 0 ? s.truncated : transcript?.truncated,
          draft: s.draft || loadDraft({ ...s, path: info.file || path }),
          model: info.model,
          thinking: info.thinkingLevel,
          autoCompaction: info.autoCompaction,
          models: s.models,
          thinkingLevels: s.thinkingLevels,
          streaming: info.streaming,
          compacting: info.compacting,
          status: "ready",
          startToken: undefined,
        };
        next[info.id] = session;
        // Replay events emitted before the app id was known.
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
      void loadModelData(set, info.id);
      refreshStats(set, info.id, info.id);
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
          status: "ready",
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
      if (draft) {
        const started = get().sessions[info.id];
        if (started) saveDraft(started, started.draft);
      }
      void loadModelData(set, info.id);
      refreshStats(set, info.id, info.id);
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
    if (s.appId) {
      closedSessions.add(s.appId);
      await api.closeSession(s.appId).catch(() => {});
    }
    set((state) => {
      const next = { ...state.sessions };
      delete next[key];
      const orphan = s.appId ? withoutOrphan(state.orphan, s.appId) : state.orphan;
      // Decide here, after the awaited close: the user may have switched chats.
      const activeKey = state.activeKey === key ? (Object.keys(next)[0] ?? null) : state.activeKey;
      return { sessions: next, activeKey, orphan };
    });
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
      sessions: { ...state.sessions, [key]: { ...s, submitting: true, error: undefined } },
    }));

    let failure: string | undefined;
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
    await api.abortSession(s.appId).catch(() => {});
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
    let tr: Transcript;
    try {
      tr = await api.readSessionAt(s.path, leafId ?? "");
    } catch (error) {
      if (!String(error instanceof Error ? error.message : error).includes(LEAF_NOT_LOADED)) {
        throw error;
      }
      // pi has already moved; keep the shown history and say it is partial.
      set((state) => {
        const cur = state.sessions[key];
        if (!cur) return state;
        return { sessions: { ...state.sessions, [key]: { ...cur, truncated: true } } };
      });
      throw new Error(
        t(
          "Moved in pi, but that point is beyond the history brandy can read. The shown history is unchanged.",
        ),
        { cause: error },
      );
    }
    set((state) => {
      const cur = state.sessions[key];
      if (!cur) return state;
      return {
        sessions: {
          ...state.sessions,
          [key]: {
            ...cur,
            entries: tr.entries,
            context: tr.context,
            truncated: tr.truncated,
          },
        },
      };
    });
  },

  async refreshContext(key) {
    const s = get().sessions[key];
    if (!s?.path) return;
    const tr = await api.readSessionAt(s.path, "").catch(() => null);
    if (!tr?.context) return;
    set((state) => {
      const cur = state.sessions[key];
      if (!cur) return state;
      return { sessions: { ...state.sessions, [key]: { ...cur, context: tr.context } } };
    });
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
    await api.navigateTree(s.appId, entryId, summarize);
    const raw = (await api.getEntries(s.appId)) as { leafId?: string } | null;
    await get().refreshTranscript(key, raw?.leafId ?? "");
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
    if (!s?.appId) return;
    await loadModelData(set, s.appId, key);
  },

  async chooseModel(key, model) {
    const s = get().sessions[key];
    if (!s?.appId) return;
    const next = await api.setModel(s.appId, model.provider, model.id);
    set((state) => {
      const cur = state.sessions[key];
      if (!cur) return state;
      return { sessions: { ...state.sessions, [key]: { ...cur, model: next } } };
    });
    const levels = await api.getThinkingLevels(s.appId).catch(() => []);
    set((state) => {
      const cur = state.sessions[key];
      if (!cur) return state;
      return { sessions: { ...state.sessions, [key]: { ...cur, thinkingLevels: levels } } };
    });
  },

  async chooseThinking(key, level) {
    const s = get().sessions[key];
    if (!s?.appId) return;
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
    const on = s.statuses["brandy-agent:plan"] !== "plan";
    await api.prompt({ sessionId: s.appId, message: `/brandy-agent-plan ${on ? "on" : "off"}` });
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
      if (early.length >= MAX_EARLY_EVENTS) return;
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
          sessions: {
            ...s.sessions,
            // pi can no longer answer its pending requests.
            [key]: {
              ...cur,
              status: "exited",
              streaming: false,
              dialogs: [],
              error: ev.error || cur.error,
            },
          },
        }));
      } else if (ev.status === "ready") {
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
        sessions: { ...s.sessions, [key]: { ...cur, error: ev.error || "pi error" } },
      }));
      return;
    }
    if (ev.kind !== "event" || !ev.raw) return;
    const event = ev.raw as PiEvent;
    const next = reduceEvent(cur, event);
    set((s) => ({ sessions: { ...s.sessions, [key]: next } }));
    if (event.type === "agent_settled" && cur.appId) {
      refreshStats(set, key, cur.appId);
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

function updateLive(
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

function ensureLive(cur: ChatSession): LiveAssistant {
  return (
    cur.live ?? {
      blocks: [],
      startedAt: now(),
      model: cur.model?.id,
      provider: cur.model?.provider,
    }
  );
}

function reduceEvent(cur: ChatSession, event: PiEvent): ChatSession {
  switch (event.type) {
    case "agent_start":
    case "turn_start":
      return { ...cur, streaming: true, error: undefined };
    case "agent_settled":
      return { ...cur, streaming: false, retry: undefined };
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
          error: msg.stopReason === "error" ? (msg.errorMessage ?? "model error") : cur.error,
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
      // Auto approvals: kept for the tool card badge, never shown as a row.
      if (entry.type === "custom" && entry.customType === APPROVAL_ENTRY) {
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
      return { ...cur, compacting: true };
    case "compaction_end": {
      if (event.result) {
        const entry: Entry = {
          id: `compaction-${now()}`,
          type: "compaction",
          summary: event.result.summary,
          tokensBefore: event.result.tokensBefore,
          firstKeptEntryId: event.result.firstKeptEntryId,
        };
        return { ...cur, compacting: false, entries: [...cur.entries, entry] };
      }
      return {
        ...cur,
        compacting: false,
        error: event.errorMessage || (event.aborted ? "compaction aborted" : cur.error),
      };
    }
    case "auto_retry_start":
      return {
        ...cur,
        retry: {
          attempt: event.attempt,
          maxAttempts: event.maxAttempts,
          message: event.errorMessage,
        },
      };
    case "auto_retry_end":
      return {
        ...cur,
        retry: undefined,
        error: event.success ? undefined : (event.finalError ?? cur.error),
      };
    case "extension_error":
      return {
        ...cur,
        error: `${event.extensionPath ?? "extension"}: ${event.error ?? "error"}`,
      };
    default:
      return cur;
  }
}

function textOf(block: import("../lib/transcript").AssistantBlock | undefined): string {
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

let agentEvents: (() => void) | null = null;

/**
 * Subscribes the store to pi events once per page. It lives outside React so
 * events keep arriving while an error fallback replaces the App.
 */
export function startAgentEvents(): () => void {
  agentEvents ??= api.onAgentEvent((ev) => useChat.getState().applyEvent(ev));
  return agentEvents;
}

export function activeItems(): ChatItem[] {
  const state = useChat.getState();
  return state.activeKey ? state.items(state.activeKey) : [];
}

// pi reuses the app id but reports the destination's companion before the
// fork/clone response returns its path. Commit the two together.
async function replaceSession(key: string, switchPi: (appId: string) => Promise<SessionInfo>) {
  const current = useChat.getState().sessions[key];
  if (!current?.appId || current.replacement || current.submitting) return false;
  useChat.setState((state) => ({
    sessions: { ...state.sessions, [key]: { ...current, replacement: {} } },
  }));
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
    try {
      tr = await api.readSession(info.file);
    } finally {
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
              truncated: tr?.truncated,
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
    throw error;
  }
}

// The id of a message_end entry the renderer added before reading the file.
// pi does not know it, so a fork must use the matching persisted entry.
const LIVE_ENTRY_PREFIX = "live-";

type PiEntries = {
  entries?: { id?: string; type?: string; message?: { role?: string; timestamp?: unknown } }[];
};

// Finds pi's entry for a live user message by the message timestamp, which pi
// stores unchanged with the entry.
async function persistedEntryId(key: string, liveId: string): Promise<string | undefined> {
  const s = useChat.getState().sessions[key];
  if (!s?.appId) return undefined;
  const live = s.entries.find((entry) => entry.id === liveId);
  const timestamp = (live?.message as { timestamp?: unknown } | undefined)?.timestamp;
  if (typeof timestamp !== "number") return undefined;
  const raw = (await api.getEntries(s.appId)) as PiEntries | null;
  const match = (raw?.entries ?? []).findLast(
    (entry) =>
      entry.type === "message" &&
      entry.message?.role === "user" &&
      entry.message.timestamp === timestamp,
  );
  return match?.id;
}

function applyExtensionUI(key: string, cur: ChatSession, req: ExtensionUIRequest) {
  if (req.method === "notify") {
    const text = req.message ?? "";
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

// A start that finishes after the user closed the tab must not leave an
// invisible pi process or a growing orphan queue.
function closeLateStart(appId: string) {
  closedSessions.add(appId);
  useChat.setState((state) => ({ orphan: withoutOrphan(state.orphan, appId) }));
  void api.closeSession(appId).catch(() => {});
}

function refreshStats(
  set: (fn: (state: Store) => Partial<Store>) => void,
  key: string,
  appId: string,
) {
  void api
    .getStats(appId)
    .then((raw) => {
      const stats = raw as SessionStats | null;
      if (!stats) return;
      set((state) => {
        const latest = state.sessions[key];
        if (!latest) return state;
        return { sessions: { ...state.sessions, [key]: { ...latest, stats } } };
      });
    })
    .catch(() => {});
}

async function loadModelData(
  set: (fn: (state: Store) => Partial<Store>) => void,
  appId: string,
  key = appId,
) {
  const [models, levels] = await Promise.all([
    api.getModels(appId).catch(() => []),
    api.getThinkingLevels(appId).catch(() => []),
  ]);
  set((state) => {
    const cur = state.sessions[key];
    if (!cur) return state;
    return { sessions: { ...state.sessions, [key]: { ...cur, models, thinkingLevels: levels } } };
  });
}
