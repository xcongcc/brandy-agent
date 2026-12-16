import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";

import { api } from "../lib/api";
import { companionIdFor } from "../lib/companion-list";
import { localizeExportError } from "../lib/export-errors";
import { focusComposer } from "../lib/focus-return";
import { t } from "../lib/i18n";
import { pathName, workspaceAt } from "../lib/paths";
import { readAloud } from "../lib/read-aloud";
import { workspaceChatKey } from "../lib/session-selection";
import { sessionTitle } from "../lib/session-title";
import { toast } from "../lib/toast";
import type { Bootstrap, PermissionPolicy, Workspace } from "../lib/types";
import type { Companion, Summary } from "../mygo";
import { discardDraft, useChat, type BlankDraft } from "../store/chat";
import type { SessionShell } from "../store/session-shell";
import type { useSessionFocus } from "./use-session-focus";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** What the session actions read from App. */
export interface SessionActionsInput {
  boot: Bootstrap | null;
  selected: Workspace | null;
  setSelected: Dispatch<SetStateAction<Workspace | null>>;
  /** The selected project's path as of the last layout, for a send that awaited trust. */
  selectedPath: RefObject<string | undefined>;
  activeKey: string | null;
  blankDraft: BlankDraft;
  setBlankDraft: (update: BlankDraft | ((current: BlankDraft) => BlankDraft)) => void;
  blankMode: PermissionPolicy | undefined;
  setBlankMode: (mode: PermissionPolicy | undefined) => void;
  ensureTrust: (ws: Workspace | null) => Promise<boolean>;
  load: () => Promise<void>;
  refreshProjectSessions: () => Promise<unknown>;
  refreshCompanions: () => Promise<unknown>;
  beginSessionFocus: ReturnType<typeof useSessionFocus>["begin"];
}

/**
 * Session orchestration: choosing a project, starting, opening, and sending
 * to chats, and the actions on the active chat (stop, compact, slim, clone,
 * navigate, fork, restore deleted messages, rename, export, reveal). Each
 * reports its outcome with a toast and refreshes the project's session list
 * where it changed.
 */
export function useSessionActions({
  boot,
  selected,
  setSelected,
  selectedPath,
  activeKey,
  blankDraft,
  setBlankDraft,
  blankMode,
  setBlankMode,
  ensureTrust,
  load,
  refreshProjectSessions,
  refreshCompanions,
  beginSessionFocus,
}: SessionActionsInput) {
  // Selecting a project keeps its active chat, else shows one of its open
  // chats or a blank chat, so the header, Changes, and the composer all follow
  // one workspace.
  const selectWorkspace = useCallback(
    (ws: Workspace) => {
      setSelected(ws);
      const chat = useChat.getState();
      chat.setActive(workspaceChatKey(chat.sessions, chat.activeKey, ws.path));
    },
    [setSelected],
  );

  const handleOpenProject = useCallback(async () => {
    try {
      const ws = await api.chooseProject();
      if (!ws) return null;
      toast.success(t("Opened {name}", { name: pathName(ws.path) }));
      await load();
      selectWorkspace(ws);
      return ws;
    } catch (err) {
      toast.error(message(err));
      return null;
    }
  }, [load, selectWorkspace]);

  const choosingChatProject = useRef(false);
  const handleNewChat = useCallback(
    async (companion?: Companion) => {
      if (!boot?.pi.compatible) {
        toast.error(t("pi is not ready"), {
          description: boot?.pi.error ?? t("Open Settings to locate a supported pi."),
        });
        return;
      }
      if (choosingChatProject.current) return;
      const focus = beginSessionFocus();
      choosingChatProject.current = true;
      let workspace = selected;
      let decided: boolean;
      try {
        if (!workspace) {
          workspace = await handleOpenProject();
          if (!workspace || !companion) {
            focus.cancel();
            return;
          }
        }
        decided = await ensureTrust(workspace);
      } finally {
        choosingChatProject.current = false;
      }
      if (!decided) {
        focus.cancel();
        return;
      }
      let companionId: string | undefined;
      if (companion) {
        try {
          companionId = await companionIdFor(companion, workspace.path);
        } catch (err) {
          focus.cancel();
          toast.error(message(err));
          return;
        }
        if (!companion.id) void refreshCompanions();
      }
      setBlankDraft({ text: "", attachments: [] });
      setBlankMode(undefined);
      await focus.select(() =>
        useChat
          .getState()
          .startNew({ cwd: workspace.path, companionId, permissionMode: blankMode }),
      );
      void refreshProjectSessions();
    },
    [
      boot?.pi,
      beginSessionFocus,
      selected,
      blankMode,
      ensureTrust,
      handleOpenProject,
      refreshProjectSessions,
      refreshCompanions,
      setBlankDraft,
      setBlankMode,
    ],
  );

  const handleOpenPath = useCallback(
    async (path: string) => {
      try {
        const ws = await api.openProject(path);
        toast.success(t("Opened {name}", { name: pathName(ws.path) }));
        await load();
        selectWorkspace(ws);
      } catch (err) {
        toast.error(message(err));
      }
    },
    [load, selectWorkspace],
  );

  const handleOpenSummary = useCallback(
    async (summary: Summary) => {
      if (!selected) return;
      const cwd = summary.cwd || selected.path;
      const ws = workspaceAt(cwd, boot?.recents);
      const focus = beginSessionFocus();
      if (!(await ensureTrust(ws))) {
        focus.cancel();
        return;
      }
      setSelected(ws);
      await focus.select(() =>
        useChat.getState().openSummary({
          path: summary.path,
          title: summary.title,
          cwd,
        }),
      );
    },
    [boot?.recents, selected, ensureTrust, beginSessionFocus, setSelected],
  );

  /**
   * Shows an open chat chosen in the sidebar, with its project. A dormant chat
   * (restored after a restart) starts pi now, once its project's trust is
   * settled; if trust is not given it stays dormant. A chat closed or started
   * while the trust dialog was open is read again: a closed one stays closed.
   */
  const selectOpenSession = useCallback(
    async (key: string) => {
      const focus = beginSessionFocus();
      const s = useChat.getState().sessions[key];
      if (s?.status === "dormant" && s.path) {
        const ws = workspaceAt(s.cwd, boot?.recents);
        if (!(await ensureTrust(ws))) {
          focus.cancel();
          return;
        }
        const now = useChat.getState().sessions[key];
        if (!now) {
          focus.cancel();
          return;
        }
        setSelected(ws);
        if (now.status !== "dormant" || !now.path) {
          focus.select(() => useChat.getState().setActive(key));
          return;
        }
        const { path, cwd, firstMessage } = now;
        await focus.select(() =>
          useChat.getState().openSummary({ path, title: firstMessage, cwd }),
        );
        return;
      }
      if (s) {
        setSelected(workspaceAt(s.cwd, boot?.recents));
      }
      focus.select(() => useChat.getState().setActive(key));
    },
    [beginSessionFocus, boot?.recents, ensureTrust, setSelected],
  );

  const startingFirstSend = useRef(false);
  const submit = useCallback(async () => {
    const chat = useChat.getState();
    if (chat.activeKey !== activeKey) return;
    const session = chat.activeSession();
    const text = session ? session.draft : blankDraft.text;
    const attachments = session ? session.attachments : blankDraft.attachments;
    if (!text.trim() && !attachments.length) return;
    if (!boot?.pi.compatible) {
      toast.error(t("pi is not ready"), {
        description: boot?.pi.error ?? t("Open Settings to locate a supported pi."),
      });
      return;
    }
    if (!selected) {
      toast.error(t("Open a project first"));
      return;
    }
    // Still inside the gesture that sends: the reply's player is made here.
    readAloud.prime();
    if (session) {
      readAloud.arm(session.key);
      await chat.send(session.key, text);
      if (useChat.getState().sessions[session.key]?.error) readAloud.unsent(session.key);
    } else {
      if (startingFirstSend.current) return;
      startingFirstSend.current = true;
      try {
        const decided = await ensureTrust(selected);
        if (!decided || useChat.getState().activeKey || selectedPath.current !== selected.path)
          return;
        const key = await chat.startNew({
          cwd: selected.path,
          draft: text,
          attachments,
          permissionMode: blankMode,
        });
        if (!key) return;
        readAloud.arm(key);
        setBlankMode(undefined);
        setBlankDraft((current) =>
          current === blankDraft ? { text: "", attachments: [] } : current,
        );
        await chat.send(key, text);
        if (useChat.getState().sessions[key]?.error) readAloud.unsent(key);
      } finally {
        startingFirstSend.current = false;
      }
    }
    void refreshProjectSessions();
  }, [
    activeKey,
    boot,
    blankDraft,
    blankMode,
    selected,
    selectedPath,
    ensureTrust,
    refreshProjectSessions,
    setBlankDraft,
    setBlankMode,
  ]);

  const stop = useCallback(() => {
    const key = useChat.getState().activeKey;
    if (key) void useChat.getState().stop(key);
  }, []);

  // Compacts sessionKey, or the active chat when none is given.
  const handleCompact = useCallback(async (focus?: string, sessionKey?: string) => {
    const key = sessionKey ?? useChat.getState().activeKey;
    try {
      const outcome = key ? await useChat.getState().compact(key, focus) : "no-session";
      if (outcome === "compacted") toast.success(t("Context compacted"));
      else if (outcome === "no-session") toast(t("No live session to compact"));
      else if (outcome === "timeout") {
        toast.warning(
          t(
            "Compaction is taking longer than brandy waits for it. pi may still finish it; the chat updates when it does.",
          ),
        );
      }
      // "reported": pi sent compaction_end with the reason, which the chat shows.
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("Compaction failed"));
    }
  }, []);

  // The chat shows a "Context slimmed" row; a refusal arrives as a notice.
  const handleSlim = useCallback(async (key: string, keep: number) => {
    try {
      if (!(await useChat.getState().slimContext(key, keep))) {
        toast(t("Wait for the current run to finish before slimming the context."));
      }
    } catch (err) {
      toast.error(message(err));
    }
  }, []);

  const handleClone = useCallback(async () => {
    const key = useChat.getState().activeKey;
    if (!key) return;
    try {
      if (!(await useChat.getState().clone(key))) return;
      toast.success(t("Branch cloned"));
      void refreshProjectSessions();
    } catch (err) {
      toast.error(message(err));
    }
  }, [refreshProjectSessions]);

  const handleNavigate = useCallback(async (entryId: string, summarize: boolean) => {
    const key = useChat.getState().activeKey;
    if (!key) return;
    try {
      await useChat.getState().navigateTree(key, entryId, summarize);
      toast.success(t("Moved to that point in the session"));
    } catch (err) {
      toast.error(message(err));
      throw err;
    }
  }, []);

  const handleFork = useCallback(
    async (entryId: string) => {
      const key = useChat.getState().activeKey;
      if (!key) return;
      try {
        if (!(await useChat.getState().fork(key, entryId))) return;
        // The transcript remounts for the new session, so focus would fall to body.
        focusComposer();
        toast.success(t("Forked into a new session"));
        void refreshProjectSessions();
      } catch (err) {
        toast.error(message(err));
      }
    },
    [refreshProjectSessions],
  );
  // Stable, so memoized transcript rows do not re-render on every App render.
  const forkEntry = useCallback((entryId: string) => void handleFork(entryId), [handleFork]);

  const restoreDeleted = useCallback((entryIds: string[]) => {
    const key = useChat.getState().activeKey;
    if (!key) return;
    useChat
      .getState()
      .restoreMessages(key, entryIds)
      .catch((err: unknown) => toast.error(message(err)));
  }, []);
  const loadEarlier = useCallback(() => {
    const key = useChat.getState().activeKey;
    if (key) void useChat.getState().loadEarlier(key);
  }, []);

  const handleRename = useCallback(
    async (name: string) => {
      const key = useChat.getState().activeKey;
      if (!key) return;
      try {
        if (!(await useChat.getState().rename(key, name))) {
          toast(t("No live session to rename"));
          return;
        }
        toast.success(t("Session renamed"));
        void refreshProjectSessions();
      } catch (err) {
        toast.error(message(err));
      }
    },
    [refreshProjectSessions],
  );

  const handleExport = useCallback(async () => {
    const s = useChat.getState().activeSession();
    if (!s?.path) {
      toast(t("Open a session before exporting"));
      return;
    }
    try {
      const path = await api.exportSession(s.path);
      toast.success(t("Session exported"), { description: path });
    } catch (err) {
      toast.error(localizeExportError(message(err)));
    }
  }, []);

  const handleReveal = useCallback(async () => {
    const s = useChat.getState().activeSession();
    if (!s?.path) return;
    try {
      await api.revealSession(s.path);
    } catch (err) {
      toast.error(message(err));
    }
  }, []);

  return {
    selectWorkspace,
    handleOpenProject,
    handleNewChat,
    handleOpenPath,
    handleOpenSummary,
    selectOpenSession,
    submit,
    stop,
    handleCompact,
    handleSlim,
    handleClone,
    handleNavigate,
    forkEntry,
    restoreDeleted,
    loadEarlier,
    handleRename,
    handleExport,
    handleReveal,
  };
}

export type SessionActions = ReturnType<typeof useSessionActions>;

/**
 * Closes the live sessions of the given files, moves the files to the Trash,
 * and reports how many were and were not deleted.
 */
export async function deleteSessionFiles(targets: string[]) {
  let deleted = 0;
  let failed = 0;
  let firstError = "";
  const live = Object.values(useChat.getState().sessions).filter(
    (item) => item.path && targets.includes(item.path),
  );
  await Promise.all(
    live.map(async (item) => {
      try {
        await useChat.getState().close(item.key);
      } catch (err) {
        if (!firstError) firstError = message(err);
      }
    }),
  );
  for (const path of targets) {
    try {
      await api.deleteSession(path);
      discardDraft(path);
      deleted++;
    } catch (err) {
      failed++;
      if (!firstError) firstError = message(err);
    }
  }
  if (failed > 0) {
    toast.error(
      t(failed === 1 ? "Session was not deleted." : "{count} sessions were not deleted.", {
        count: failed,
      }),
      firstError ? { description: firstError } : undefined,
    );
  }
  if (deleted > 0) {
    toast.success(
      t(deleted === 1 ? "Session moved to Trash" : "{count} sessions moved to Trash", {
        count: deleted,
      }),
    );
  }
}

/**
 * Notifies when a run in any open chat finishes while the window is not
 * focused, if notifications are on in Settings.
 */
export function useRunNotifications(
  sessions: Record<string, SessionShell>,
  enabled: boolean,
): void {
  const busySessions = useRef<Record<string, boolean>>({});
  useEffect(() => {
    const next: Record<string, boolean> = {};
    for (const session of Object.values(sessions)) {
      const busy = session.streaming || session.status === "loading";
      next[session.key] = busy;
      const wasBusy = busySessions.current[session.key];
      if (enabled && wasBusy && !busy && session.status === "ready" && !document.hasFocus()) {
        void api
          .notify(
            session.key,
            sessionTitle(session),
            session.error ? t("Run failed") : t("Run finished"),
          )
          .catch(() => {});
      }
    }
    busySessions.current = next;
  }, [sessions, enabled]);
}
