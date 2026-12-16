import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Copy,
  FolderOpen,
  FolderGit2,
  GitBranch,
  HelpCircle,
  LogIn,
  Minimize2,
  PanelLeft,
  Palette as PaletteIcon,
  PanelRight,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Settings2,
  RotateCw,
  Scissors,
  Search,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  useState,
} from "react";
import { Toaster, toast } from "../lib/toast";

import { ActiveTranscript } from "../components/ActiveTranscript";
import { BrandMark } from "../components/BrandMark";
import { CommandPalette, type PaletteAction } from "../components/CommandPalette";
import { Composer } from "../components/Composer";
import { SessionCompactFocusDialog } from "../components/CompactFocusDialog";
import { SessionSlimContextDialog } from "../components/SlimContextDialog";
import { CompanionDialog, type CompanionForm } from "../components/CompanionDialog";
import { CompanionSection } from "../components/CompanionSection";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DeleteMessageDialog } from "../components/DeleteMessageDialog";
import type { DeleteRequest } from "../components/DeletedMessages";
import { DialogDockBoundary } from "../components/DialogDock";
import { EmptyState } from "../components/EmptyState";
import {
  DialogBoundary,
  ErrorBoundary,
  InlineErrorFallback,
  PanelErrorFallback,
} from "../components/ErrorBoundary";
import { LoginUnsupportedNote } from "../components/LoginUnsupported";
import { ExtensionStatusRail } from "../components/ExtensionStatusRail";
import { PlanApprovalDock } from "../components/PlanApprovalDock";
import {
  dropPlanReview,
  openPlanReview,
  PlanReviewDialogs,
  type PlanReviewTarget,
  setPlanReviewOpen,
} from "../components/PlanReviewDialog";
import { QueuedMessages } from "../components/QueuedMessages";
import { MCPDialog } from "../components/MCPDialog";
import { ModelPickerDialog } from "../components/ModelPickerDialog";
import { PiConfigDialog } from "../components/PiConfigDialog";
import { RenameDialog } from "../components/RenameDialog";
import { RightPanel } from "../components/RightPanel";
import { SessionAnnouncer } from "../components/SessionAnnouncer";
import { SessionErrorBanner } from "../components/SessionErrorBanner";
import { FocusReturn } from "../components/FocusReturn";
import { SessionActions } from "../components/SessionActions";
import { SessionTranscript, type ReplyJumpRequest } from "../components/SessionTranscript";
import { SessionTreeDialog } from "../components/SessionTreeDialog";
import { SettingsDialog } from "../components/SettingsDialog";
import { TrustDialog } from "../components/TrustDialog";
import { WorktreeDialog } from "../components/WorktreeDialog";
import { Sidebar } from "../components/Sidebar";
import { TopBar } from "../components/TopBar";
import { Button } from "../components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/ui/tooltip";
import { api, insideShell } from "../lib/api";
import { readAloud } from "../lib/read-aloud";
import { crashCheck } from "../lib/crash-switch";
import { composerField, focusComposer, returnFocusTo } from "../lib/focus-return";
import { setLocale, t } from "../lib/i18n";
import { isImeEnter } from "../lib/ime";
import { sessionTitle } from "../lib/session-title";
import { idleChoiceRevision, saveOptimisticChoice } from "../lib/optimistic-choice";
import { usePanelLayout } from "../lib/panel-layout";
import { pathName, workspaceAt } from "../lib/paths";
import { formatShortcut, setPlatform } from "../lib/platform";
import { useProjectSessions } from "../lib/project-sessions";
import { workspaceChatKey } from "../lib/session-selection";
import { settingsNotices } from "../lib/settings-notices";
import type { Companion, Info as TrustInfo, Summary } from "../mygo";
import { shownBreakdown } from "../lib/companion-hide";
import { companionIdFor, useCompanionList } from "../lib/companion-list";
import { composerPermission } from "../lib/permission-mode";
import { planCandidate, PLAN_STATUS, planText } from "../lib/plan-approval";
import { localizeExportError } from "../lib/export-errors";
import { canEditMessages, discardDraft, useChat } from "../store/chat";
import { useSessionShells } from "../store/session-shell";
import {
  paletteOf,
  type Bootstrap,
  type PermissionPolicy,
  type MenuCommand,
  type Palette,
  type Settings,
  type Theme,
  type Workspace,
} from "../lib/types";
import { shortcutCommand, shortcuts } from "./shortcuts";
import { useSessionFocus } from "./use-session-focus";

const LoginDialog = lazy(() =>
  import("../components/LoginDialog").then((m) => ({ default: m.LoginDialog })),
);

/** Applies the interface and code sizes. `load()` is the only writer, so the App root mounts already zoomed. */
function applyDisplaySettings(settings: Settings) {
  const root = document.documentElement;
  root.style.setProperty("--code-font-size", `${settings.codeFontSize}px`);
  root.style.setProperty("--ui-scale", String(settings.uiFontSize / 14));
}

// Once per page, not per mount: an error fallback's Try again remounts App and
// must not announce settings notices or review pi's configuration again.
const newSettingsNotices = settingsNotices();
let piConfigChecked = false;

// The first item a panel that opens over the transcript focuses: its current
// item (the open chat, the selected tab), else its first control.
function panelStart(root: HTMLElement, current: string): HTMLElement | null {
  return (
    root.querySelector<HTMLElement>(current) ??
    root.querySelector<HTMLElement>(
      "aside button:not([disabled]), aside input, aside [tabindex]:not([tabindex='-1'])",
    )
  );
}

const panelToggle = (panel: "sidebar" | "changes") => () =>
  document.querySelector<HTMLElement>(`[data-panel-toggle="${panel}"]`);

export function App() {
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [selected, setSelected] = useState<Workspace | null>(null);
  // The new-chat draft and mode live in the store so a remount keeps them.
  const blankDraft = useChat((s) => s.blankDraft);
  const setBlankDraft = useChat((s) => s.setBlankDraft);
  const blankMode = useChat((s) => s.blankMode);
  const setBlankMode = useChat((s) => s.setBlankMode);
  const selectedPath = useRef(selected?.path);
  useLayoutEffect(() => {
    selectedPath.current = selected?.path;
  }, [selected?.path]);
  const [theme, setTheme] = useState<Theme>("system");
  const [colorPalette, setColorPalette] = useState<Palette>("amber");
  // The last theme and palette known to be saved; a failed save restores them.
  const savedTheme = useRef<Theme>("system");
  const savedPalette = useRef<Palette>("amber");
  const {
    rootRef,
    stage: layoutStage,
    sidebarOpen,
    rightOpen,
    setSidebarOpen,
    setRightOpen,
    toggleSidebar,
    toggleRight,
    closeSidebarIfOverlay: closeOverlaySidebar,
  } = usePanelLayout(boot?.settings.uiFontSize);
  // Where focus goes when the sidebar closes while it holds focus: its top-bar
  // toggle, or the composer after a choice in the overlay closed it.
  const { begin: beginSessionFocus, restoreOverlay } = useSessionFocus();
  const sidebarLeave = useRef<"toggle" | "composer" | "session">("toggle");
  const closeSidebarIfOverlay = useCallback(
    (sessionChoice = false) => {
      if (closeOverlaySidebar()) sidebarLeave.current = sessionChoice ? "session" : "composer";
    },
    [closeOverlaySidebar],
  );
  const leaveSidebar = useCallback(() => {
    const target = sidebarLeave.current;
    sidebarLeave.current = "toggle";
    if (target === "session") restoreOverlay(panelToggle("sidebar"));
    else returnFocusTo(target === "composer" ? composerField : panelToggle("sidebar"));
  }, [restoreOverlay]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [companionEditor, setCompanionEditor] = useState<{ companion: Companion | null } | null>(
    null,
  );
  const choosingChatProject = useRef(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mcpOpen, setMCPOpen] = useState(false);
  const [piConfigOpen, setPiConfigOpen] = useState(false);
  const [piConfigHash, setPiConfigHash] = useState("");
  const [worktreeOpen, setWorktreeOpen] = useState(false);
  const [treeOpen, setTreeOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  // The chat the focus dialog compacts; null while it is closed.
  const [compactFocusKey, setCompactFocusKey] = useState<string | null>(null);
  const closeCompactFocus = useCallback(() => setCompactFocusKey(null), []);
  // The chat the slim dialog slims; null while it is closed.
  const [slimKey, setSlimKey] = useState<string | null>(null);
  const closeSlim = useCallback(() => setSlimKey(null), []);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  // Plan review drafts, one per chat and offered plan; at most one is open.
  const [planReviews, setPlanReviews] = useState<PlanReviewTarget[]>([]);
  const planReviewOpenChange = useCallback(
    (target: PlanReviewTarget, open: boolean) =>
      setPlanReviews((drafts) => setPlanReviewOpen(drafts, target, open)),
    [],
  );
  // The plan is no longer offered (approved, a run started, the chat closed).
  // An open dialog unmounts without its close, so focus that fell to the page
  // goes to the composer.
  const planReviewGone = useCallback((target: PlanReviewTarget) => {
    setPlanReviews((drafts) => dropPlanReview(drafts, target));
    requestAnimationFrame(() => returnFocusTo(composerField));
  }, []);
  // Bumped to open find in chat or move focus back to it.
  const [findSignal, setFindSignal] = useState(0);
  /** Opens find in chat (Mod+F, the menu, the palette) unless a modal dialog holds focus. */
  const requestFind = useCallback(() => {
    if (document.querySelector('[data-slot="dialog-popup"], [role="dialog"][aria-modal="true"]'))
      return;
    setFindSignal((n) => n + 1);
  }, []);
  // A new object for each press of Previous reply or Next reply.
  const [replyJump, setReplyJump] = useState<ReplyJumpRequest | null>(null);
  /**
   * Moves the transcript to the previous or next reply unless a modal dialog
   * holds focus. The palette runs it after it has closed (`afterClose`).
   */
  const requestReplyJump = useCallback((direction: 1 | -1) => {
    if (document.querySelector('[data-slot="dialog-popup"], [role="dialog"][aria-modal="true"]'))
      return;
    setReplyJump({ direction });
  }, []);
  // What a reply jump reports to the session announcer; a new object each time.
  const [jumpNotice, setJumpNotice] = useState<{ text: string } | null>(null);
  const announceJump = useCallback((text: string) => setJumpNotice({ text }), []);
  const [trustOpen, setTrustOpen] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [deleteTargets, setDeleteTargets] = useState<string[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [messageDelete, setMessageDelete] = useState<DeleteRequest | null>(null);
  const [deletingMessage, setDeletingMessage] = useState(false);
  const [trustInfo, setTrustInfo] = useState<TrustInfo | null>(null);
  const trustResolver = useRef<((decided: boolean) => void) | null>(null);
  // "git" when Review trust opened the dialog, which changes the saved-toast.
  const trustOrigin = useRef<"git" | "session">("session");
  // Bumped after every trust dialog, so the panel and the worktree dialog
  // read the project's trust again.
  const [trustRevision, setTrustRevision] = useState(0);
  const {
    list: companionList,
    refresh: refreshCompanions,
    replace: replaceCompanions,
  } = useCompanionList(selected?.path ?? "", trustRevision, Boolean(boot));

  // Shells: a streaming delta does not render the App again (#25, #301).
  const sessions = useSessionShells();
  const activeKey = useChat((s) => s.activeKey);
  const active = activeKey ? (sessions[activeKey] ?? null) : null;
  const activeCompanion = active?.replacement
    ? undefined
    : companionList?.known.find((item) => item.id === active?.companionId);
  // Only a companion of the open project's list can be edited from the chat.
  const activeEditable = activeCompanion
    ? companionList?.companions.find((item) => item.id === activeCompanion.id)
    : undefined;
  const displayWorkspace = useMemo(() => {
    if (!active?.cwd) return selected;
    return workspaceAt(active.cwd, [...(boot?.recents ?? []), ...(selected ? [selected] : [])]);
  }, [active?.cwd, boot?.recents, selected]);
  useEffect(() => {
    const cwd = active?.cwd;
    if (!cwd) return;
    setSelected((current) => {
      if (current?.path === cwd) return current;
      return workspaceAt(cwd, boot?.recents);
    });
  }, [active?.cwd, boot?.recents]);
  const openSessions = useMemo(() => Object.values(sessions), [sessions]);

  const loadRevision = useRef(0);
  const load = useCallback(async () => {
    const revision = ++loadRevision.current;
    const themeRevision = idleChoiceRevision(savedTheme);
    const paletteRevision = idleChoiceRevision(savedPalette);
    try {
      const next = await api.bootstrap();
      if (revision !== loadRevision.current) return;
      // Before the first render with this boot, so shortcuts and the App root
      // measurement already see the platform and the interface size, and the
      // first frame is in the language the app shows.
      setPlatform(next.platform);
      applyDisplaySettings(next.settings);
      setLocale(next.language);
      setBoot(next);
      if (themeRevision !== undefined && themeRevision === idleChoiceRevision(savedTheme)) {
        savedTheme.current = next.settings.theme;
        setTheme(savedTheme.current);
      }
      if (paletteRevision !== undefined && paletteRevision === idleChoiceRevision(savedPalette)) {
        savedPalette.current = paletteOf(next.settings.palette);
        setColorPalette(savedPalette.current);
      }
      setSelected((current) => {
        if (current) {
          return next.recents.find((r) => r.path === current.path) ?? current;
        }
        return (
          next.recents.find((r) => r.path === next.settings.lastWorkspace) ??
          next.recents[0] ??
          null
        );
      });
      setFatal(null);
    } catch (err) {
      if (revision === loadRevision.current) {
        setFatal(err instanceof Error ? err.message : String(err));
      }
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (boot) setPiConfigHash(boot.settings.piConfigHash ?? "");
  }, [boot?.settings.piConfigHash, boot]);

  // Read aloud follows the saved speech settings and belongs to the session
  // shown: another session stops it and drops the audio kept for replay.
  const speechSettings = boot?.settings.speech;
  useEffect(() => {
    readAloud.configure(speechSettings ?? null);
  }, [speechSettings]);
  const shownSession = active?.appId;
  useEffect(() => () => readAloud.reset(), [shownSession]);
  // Reading without a click: the reply that ends the run of a message sent
  // while it was on is read, in the chat shown. Replies that were there
  // before, or that arrive in a chat not shown, are not.
  useEffect(() => readAloud.show(activeKey ?? null), [activeKey]);
  const reading = useSyncExternalStore(readAloud.subscribe, readAloud.snapshot);

  // The preview's crash probe. load() applies the language before setBoot, so
  // the fallback is in the language the app shows.
  useEffect(() => {
    if (boot) crashCheck("root");
  });

  // load() applies the language before setBoot, so the notice is in it.
  useEffect(() => {
    if (!boot) return;
    for (const notice of newSettingsNotices(boot)) {
      if (notice.kind === "damaged") {
        toast.warning(t("Settings file was damaged"), {
          description: t("brandy kept the damaged file as {path}.", { path: notice.backup }),
          timeout: 0,
        });
      } else {
        toast.warning(t("Settings could not be read"), {
          description: t(
            "brandy will not change {path} until it can read it. Fix the file's permissions; the next save reloads it.",
            { path: notice.path },
          ),
          timeout: 0,
        });
      }
    }
  }, [boot]);

  // Review pi's configuration once per app session when it changed since the
  // last confirmation. This reads only; the dialog writes after a user action.
  useEffect(() => {
    if (!boot || !insideShell || boot.pi.checking || !boot.pi.compatible) return;
    if (piConfigChecked) return;
    piConfigChecked = true;
    void api
      .piConfigInspect(selected?.path ?? "")
      .then((snap) => {
        // An empty configuration has nothing to review; do not interrupt.
        const empty =
          !snap.defaults.provider &&
          !snap.defaults.model &&
          !snap.defaults.thinking &&
          snap.providers.length === 0 &&
          snap.skills.length === 0 &&
          snap.extensions.length === 0 &&
          snap.packages.length === 0 &&
          snap.userMcp.length === 0;
        if (!empty && snap.fingerprint !== (boot.settings.piConfigHash ?? "")) {
          setPiConfigOpen(true);
        }
      })
      .catch(() => {});
  }, [boot, selected?.path]);

  // Development-only deep link: `mygo dev` can open a real session for QA.
  useEffect(() => {
    if (!boot || !insideShell) return;
    const params = new URLSearchParams(window.location.search);
    const path = params.get("session");
    const prompt = params.get("prompt");
    if (!path && !prompt) return;
    history.replaceState(null, "", window.location.pathname);
    if (!path) return;
    void (async () => {
      const summary = await api.summarySession(path);
      if (!summary.path) return;
      setSelected(workspaceAt(summary.cwd, boot.recents));
      await useChat.getState().openSummary({
        path: summary.path,
        title: summary.title,
        cwd: summary.cwd,
      });
      if (prompt) {
        const key = useChat.getState().activeKey;
        if (key) await useChat.getState().send(key, prompt);
      }
    })().catch((err) => toast.error(err instanceof Error ? err.message : String(err)));
  }, [boot]);

  const busySessions = useRef<Record<string, boolean>>({});
  useEffect(() => {
    const enabled = Boolean(boot?.settings.notifications);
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
  }, [sessions, boot?.settings.notifications]);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!anchor) return;
      const href = anchor.getAttribute("href");
      if (!href) return;
      if (/^(https?:|mailto:)/i.test(href)) {
        event.preventDefault();
        void api.openExternal(href);
      } else if (!anchor.hasAttribute("download") && !href.startsWith("#")) {
        // Relative, data:, javascript: and other scheme links must not replace
        // the app page. Downloads and in-page fragments are allowed.
        event.preventDefault();
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  useEffect(() => {
    if (!boot) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = theme === "dark" || (theme === "system" && media.matches);
      document.documentElement.classList.toggle("dark", dark);
      document.documentElement.style.colorScheme =
        theme === "light" ? "light" : theme === "dark" ? "dark" : "light dark";
    };
    apply();
    if (theme !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme, boot]);

  useEffect(() => {
    if (!boot) return;
    document.documentElement.dataset.palette = colorPalette;
  }, [colorPalette, boot]);

  const openSessionPaths = useMemo(
    () =>
      Object.values(sessions)
        .map((session) => session.path)
        .filter((path): path is string => Boolean(path))
        .sort((a, b) => a.localeCompare(b))
        .join("\n"),
    [sessions],
  );
  const { projectSessions, refreshProjectSessions } = useProjectSessions(
    boot?.recents,
    selected?.path,
    openSessionPaths,
  );

  // Selecting a project keeps its active chat, else shows one of its open
  // chats or a blank chat, so the header, Changes, and the composer all follow
  // one workspace.
  const selectWorkspace = useCallback((ws: Workspace) => {
    setSelected(ws);
    const chat = useChat.getState();
    chat.setActive(workspaceChatKey(chat.sessions, chat.activeKey, ws.path));
  }, []);

  // Resolves whether a session may start. The backend derives the trust it
  // passes to pi from the stored decision; this only collects that decision.
  const ensureTrust = useCallback(async (ws: Workspace | null) => {
    if (!ws) return true;
    try {
      const info = await api.workspaceTrust(ws.path);
      if (!info.requiresTrust) return true;
      if (info.decision === "trusted" || info.decision === "untrusted") return true;
      if (trustResolver.current) return false;
      return await new Promise<boolean>((resolve) => {
        trustResolver.current = resolve;
        setTrustInfo(info);
        setTrustOpen(true);
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      return false;
    }
  }, []);

  const restoredLast = useRef(false);
  useEffect(() => {
    if (!boot || !insideShell || restoredLast.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("session")) return;
    restoredLast.current = true;
    let last = "";
    try {
      last = localStorage.getItem("brandy-agent:last-session") ?? "";
    } catch {
      return;
    }
    if (!last) return;
    void (async () => {
      try {
        const summary = await api.summarySession(last);
        if (!summary.path) return;
        const ws = workspaceAt(summary.cwd, boot.recents);
        setSelected(ws);
        if (!(await ensureTrust(ws))) return;
        await useChat.getState().openSummary({
          path: summary.path,
          title: summary.title,
          cwd: summary.cwd,
        });
        void refreshProjectSessions();
      } catch {
        try {
          if (localStorage.getItem("brandy-agent:last-session") === last) {
            localStorage.removeItem("brandy-agent:last-session");
          }
        } catch {
          // ignore
        }
      }
    })();
  }, [boot, ensureTrust, refreshProjectSessions]);

  const settleTrust = useCallback((decided: boolean) => {
    const resolve = trustResolver.current;
    trustResolver.current = null;
    trustOrigin.current = "session";
    setTrustOpen(false);
    setTrustInfo(null);
    setTrustRevision((v) => v + 1);
    resolve?.(decided);
  }, []);

  // Opens the trust dialog from Review trust, even for a folder without pi
  // resources, because trust also decides whether brandy runs Git there.
  // after runs once the dialog is closed, whatever was chosen.
  const requestTrust = useCallback(async (path: string, after?: () => void) => {
    try {
      if (trustResolver.current) return;
      const info = await api.workspaceTrust(path);
      if (trustResolver.current) return;
      await new Promise<boolean>((resolve) => {
        trustResolver.current = resolve;
        trustOrigin.current = "git";
        setTrustInfo(info);
        setTrustOpen(true);
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      after?.();
    }
  }, []);

  const chooseTrust = useCallback(
    async (trustedChoice: boolean) => {
      const info = trustInfo;
      if (!info) {
        settleTrust(false);
        return;
      }
      try {
        await api.setTrust(info.path, trustedChoice ? "trusted" : "untrusted");
        if (trustOrigin.current === "git" || !info.requiresTrust) {
          toast.success(
            trustedChoice
              ? t("Project trusted. brandy can now run Git in {root}.", {
                  root: info.gitRoot || info.path,
                })
              : t("Project set to untrusted. brandy will not run Git here."),
          );
        } else {
          toast.success(
            trustedChoice
              ? info.gitRoot
                ? t("Project trusted for new sessions. Git changes are shown too.")
                : t("Project trusted for new sessions")
              : t("Project set to untrusted"),
          );
        }
      } catch (err) {
        // Nothing was saved, so do not start a session as if it had been.
        toast.error(err instanceof Error ? err.message : String(err));
        settleTrust(false);
        return;
      }
      settleTrust(true);
    },
    [settleTrust, trustInfo],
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
      toast.error(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, [load, selectWorkspace]);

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
          toast.error(err instanceof Error ? err.message : String(err));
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
    ],
  );

  const saveCompanion = async (form: CompanionForm) => {
    const current = companionEditor?.companion;
    await api.saveCompanion({
      id: current?.id ?? "",
      scope: current?.scope ?? "",
      file: current?.id ? "" : (current?.file ?? ""),
      revision: current?.revision ?? "",
      ...form,
      cwd: selected?.path ?? "",
    });
    await refreshCompanions();
  };

  const deleteCompanion = async (companion: Companion) => {
    const cwd = selected?.path ?? "";
    await api.deleteCompanion(await companionIdFor(companion, cwd), cwd);
    await refreshCompanions();
  };

  const handleOpenPath = useCallback(
    async (path: string) => {
      try {
        const ws = await api.openProject(path);
        toast.success(t("Opened {name}", { name: pathName(ws.path) }));
        await load();
        selectWorkspace(ws);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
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
    [boot?.recents, selected, ensureTrust, beginSessionFocus],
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
  }, [activeKey, boot, blankDraft, blankMode, selected, ensureTrust, refreshProjectSessions]);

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

  // The focus dialog opens only for a session pi runs, as Compact context
  // reports a missing one at once rather than after the user has typed. It
  // keeps that session even if another chat becomes active meanwhile.
  const openCompactFocus = useCallback(() => {
    const { activeKey: key, sessions } = useChat.getState();
    if (key && sessions[key]?.appId) setCompactFocusKey(key);
    else toast(t("No live session to compact"));
  }, []);

  // Like the focus dialog, the slim dialog keeps the chat it opened for.
  const openSlim = useCallback(() => {
    const { activeKey: key, sessions } = useChat.getState();
    if (key && sessions[key]?.appId) setSlimKey(key);
    else toast(t("No live session to slim"));
  }, []);

  // The chat shows a "Context slimmed" row; a refusal arrives as a notice.
  const handleSlim = useCallback(async (key: string, keep: number) => {
    try {
      if (!(await useChat.getState().slimContext(key, keep))) {
        toast(t("Wait for the current run to finish before slimming the context."));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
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
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, [refreshProjectSessions]);

  const handleNavigate = useCallback(async (entryId: string, summarize: boolean) => {
    const key = useChat.getState().activeKey;
    if (!key) return;
    try {
      await useChat.getState().navigateTree(key, entryId, summarize);
      toast.success(t("Moved to that point in the session"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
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
        toast.error(err instanceof Error ? err.message : String(err));
      }
    },
    [refreshProjectSessions],
  );
  // Stable, so memoized transcript rows do not re-render on every App render.
  const forkEntry = useCallback((entryId: string) => void handleFork(entryId), [handleFork]);
  const requestDelete = useCallback((request: DeleteRequest) => setMessageDelete(request), []);
  const confirmDelete = useCallback(async (request: DeleteRequest) => {
    const key = useChat.getState().activeKey;
    if (!key) return;
    setDeletingMessage(true);
    try {
      await useChat.getState().deleteMessages(key, request.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingMessage(false);
      setMessageDelete(null);
    }
  }, []);
  const restoreDeleted = useCallback((entryIds: string[]) => {
    const key = useChat.getState().activeKey;
    if (!key) return;
    useChat
      .getState()
      .restoreMessages(key, entryIds)
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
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
        toast.error(err instanceof Error ? err.message : String(err));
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
      toast.error(localizeExportError(err instanceof Error ? err.message : String(err)));
    }
  }, []);

  const handleReveal = useCallback(async () => {
    const s = useChat.getState().activeSession();
    if (!s?.path) return;
    try {
      await api.revealSession(s.path);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const runMenu = useCallback(
    (command: MenuCommand["command"]) => {
      switch (command) {
        case "newChat":
          void handleNewChat();
          break;
        case "openProject":
          void handleOpenProject();
          break;
        case "settings":
          setSettingsOpen(true);
          break;
        case "commandPalette":
          setPaletteOpen(true);
          break;
        case "toggleSidebar":
          toggleSidebar();
          break;
        case "toggleChanges":
          toggleRight();
          break;
        case "stop":
          stop();
          break;
        case "closeSession":
          if (activeKey) void useChat.getState().close(activeKey);
          break;
        case "compact":
          void handleCompact();
          break;
        case "compactFocus":
          openCompactFocus();
          break;
        case "slimContext":
          openSlim();
          break;
        case "sessionTree":
          setTreeOpen(true);
          break;
        case "renameSession":
          setRenameOpen(true);
          break;
        case "exportHtml":
          void handleExport();
          break;
        case "revealSession":
          void handleReveal();
          break;
        case "modelPicker":
          setModelPickerOpen(true);
          break;
        case "find":
          requestFind();
          break;
        case "previousReply":
          requestReplyJump(-1);
          break;
        case "nextReply":
          requestReplyJump(1);
          break;
        default:
          toast(t("Unhandled menu command: {command}", { command }));
      }
    },
    [
      activeKey,
      handleCompact,
      handleExport,
      handleNewChat,
      handleOpenProject,
      handleReveal,
      openCompactFocus,
      openSlim,
      requestFind,
      requestReplyJump,
      stop,
    ],
  );

  useEffect(() => {
    const offMenu = api.onMenuCommand((p) => runMenu(p.command));
    const offPi = api.onPiStatus((pi) => setBoot((b) => (b ? { ...b, pi } : b)));
    return () => {
      offMenu();
      offPi();
    };
  }, [runMenu]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.defaultPrevented || isImeEnter({ nativeEvent: e })) return;
        if (
          document.querySelector(
            '[data-slot="dialog-popup"], [role="dialog"][aria-modal="true"], [role="menu"]',
          )
        )
          return;
        const session = useChat.getState().activeSession();
        if (session?.held) {
          e.preventDefault();
          useChat.getState().cancelHeld(session.key);
          return;
        }
        if (!session?.dialogs.length && session?.streaming) {
          e.preventDefault();
          stop();
        }
        return;
      }
      const command = shortcutCommand(e);
      if (!command) return;
      e.preventDefault();
      runMenu(command);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [runMenu, stop]);

  const chooseTheme = useCallback(
    (next: Theme) =>
      saveOptimisticChoice({
        committed: savedTheme,
        next,
        apply: setTheme,
        save: () => api.setTheme(next),
      }),
    [],
  );

  const choosePalette = useCallback(
    (next: Palette) =>
      saveOptimisticChoice({
        committed: savedPalette,
        next,
        apply: setColorPalette,
        save: () => api.setPreferences({ palette: next }),
      }),
    [],
  );

  const actions = useMemo<PaletteAction[]>(() => {
    if (!boot) return [];
    return [
      {
        id: "new",
        label: "New chat",
        group: "Session",
        icon: Plus,
        shortcut: formatShortcut(shortcuts.newChat),
        run: () => void handleNewChat(),
      },
      {
        id: "open",
        label: "Open project…",
        group: "Workspace",
        icon: FolderOpen,
        shortcut: formatShortcut(shortcuts.openProject),
        run: () => void handleOpenProject(),
      },
      {
        id: "worktrees",
        label: "Manage worktrees…",
        group: "Workspace",
        icon: FolderGit2,
        run: () => setWorktreeOpen(true),
      },
      {
        id: "tree",
        label: "Session tree…",
        group: "Session",
        icon: GitBranch,
        shortcut: formatShortcut(shortcuts.sessionTree),
        run: () => setTreeOpen(true),
      },
      {
        id: "find",
        label: "Find in chat…",
        group: "Session",
        icon: Search,
        shortcut: formatShortcut(shortcuts.find),
        afterClose: true,
        run: requestFind,
      },
      {
        id: "previous-reply",
        label: "Previous reply",
        group: "Session",
        icon: ChevronUp,
        shortcut: formatShortcut(shortcuts.previousReply),
        afterClose: true,
        run: () => requestReplyJump(-1),
      },
      {
        id: "next-reply",
        label: "Next reply",
        group: "Session",
        icon: ChevronDown,
        shortcut: formatShortcut(shortcuts.nextReply),
        afterClose: true,
        run: () => requestReplyJump(1),
      },
      {
        id: "clone",
        label: "Clone branch",
        group: "Session",
        icon: Copy,
        run: () => void handleClone(),
      },
      {
        id: "compact",
        label: "Compact context",
        group: "Session",
        icon: Minimize2,
        shortcut: formatShortcut(shortcuts.compact),
        run: () => void handleCompact(),
      },
      {
        id: "compact-focus",
        label: "Compact with focus…",
        group: "Session",
        icon: Minimize2,
        run: openCompactFocus,
      },
      {
        id: "slim-context",
        label: "Slim context…",
        group: "Session",
        icon: Scissors,
        run: openSlim,
      },
      {
        id: "rename",
        label: "Rename session…",
        group: "Session",
        icon: Pencil,
        run: () => setRenameOpen(true),
      },
      boot.loginSupported
        ? {
            id: "login",
            label: "Connect a provider…",
            group: "Providers",
            icon: LogIn,
            run: () => setLoginOpen(true),
          }
        : {
            id: "login-terminal",
            label: "Sign in from a terminal…",
            group: "Providers",
            icon: LogIn,
            detail: t("See Models and providers in Pi configuration."),
            run: () => setPiConfigOpen(true),
          },
      {
        id: "mcp",
        label: "Manage MCP servers…",
        group: "Providers",
        icon: Server,
        run: () => setMCPOpen(true),
      },
      {
        id: "model",
        label: "Model & thinking…",
        group: "Preferences",
        icon: Sparkles,
        shortcut: formatShortcut(shortcuts.modelPicker),
        run: () => setModelPickerOpen(true),
      },
      {
        id: "palette-amber",
        label: "Palette: Amber",
        group: "Preferences",
        icon: PaletteIcon,
        run: () => void choosePalette("amber"),
      },
      {
        id: "palette-graphite",
        label: "Palette: Graphite",
        group: "Preferences",
        icon: PaletteIcon,
        run: () => void choosePalette("graphite"),
      },
      {
        id: "palette-teal",
        label: "Palette: Teal",
        group: "Preferences",
        icon: PaletteIcon,
        run: () => void choosePalette("teal"),
      },
      {
        id: "palette-ink",
        label: "Palette: Ink",
        group: "Preferences",
        icon: PaletteIcon,
        run: () => void choosePalette("ink"),
      },
      {
        id: "settings",
        label: "Open settings",
        group: "Preferences",
        icon: Settings2,
        shortcut: formatShortcut(shortcuts.settings),
        run: () => setSettingsOpen(true),
      },
      {
        id: "sidebar",
        label: "Toggle sidebar",
        group: "View",
        icon: PanelLeft,
        shortcut: formatShortcut(shortcuts.toggleSidebar),
        run: toggleSidebar,
      },
      {
        id: "changes",
        label: "Toggle changes panel",
        group: "View",
        icon: PanelRight,
        shortcut: formatShortcut(shortcuts.toggleChanges),
        run: toggleRight,
      },
      {
        id: "pi",
        label: "Check pi installation",
        group: "Help",
        icon: RefreshCw,
        run: async () => {
          const st = await api.checkPi();
          toast(
            st.compatible
              ? t("pi {version} is ready", { version: st.version ?? "" })
              : (st.error ?? t("pi was not found")),
          );
          await load();
        },
      },
      {
        id: "pi-docs",
        label: "Open pi documentation",
        group: "Help",
        icon: HelpCircle,
        run: () => void api.openExternal("https://pi.dev/docs/latest"),
      },
      ...(!insideShell
        ? ([
            {
              id: "preview-trust",
              label: "Preview trust dialog",
              group: "Preview",
              icon: Settings2,
              run: () => {
                setTrustInfo({
                  path: "/Users/you/Projects/atlas",
                  requiresTrust: true,
                  resources: [".pi/settings.json", ".pi/extensions/local-tools.ts", ".pi/skills"],
                  decision: "undecided",
                  source: "none",
                  effective: false,
                  changed: false,
                  gitAllowed: false,
                  gitRoot: "/Users/you/Projects/atlas",
                });
                setTrustOpen(true);
              },
            },
            {
              id: "preview-trust-changed",
              label: "Preview changed trust dialog",
              group: "Preview",
              icon: Settings2,
              run: () => {
                setTrustInfo({
                  path: "/Users/you/Projects/atlas",
                  requiresTrust: true,
                  resources: [".pi/extensions", ".pi/mcp.json", ".pi/settings.json"],
                  decision: "undecided",
                  source: "app",
                  effective: false,
                  changed: true,
                  gitAllowed: false,
                  gitRoot: "/Users/you/Projects/atlas",
                });
                setTrustOpen(true);
              },
            },
            {
              id: "preview-approval",
              label: "Preview approval dock",
              group: "Preview",
              icon: ShieldAlert,
              run: () => {
                const state = useChat.getState();
                const active = state.activeKey ? state.sessions[state.activeKey] : undefined;
                if (!active?.appId) {
                  toast(t("Open a chat before previewing an approval."));
                  return;
                }
                void api.previewApproval(active.appId);
              },
            },
            {
              id: "preview-retry",
              label: "Preview automatic retry",
              group: "Preview",
              icon: RotateCw,
              run: () => {
                const state = useChat.getState();
                const active = state.activeKey ? state.sessions[state.activeKey] : undefined;
                if (!active?.appId) {
                  toast(t("Open a chat before previewing a retry."));
                  return;
                }
                api.previewRetry(active.appId);
              },
            },
            {
              id: "preview-overflow",
              label: "Preview context overflow",
              group: "Preview",
              icon: Minimize2,
              run: () => {
                const state = useChat.getState();
                const active = state.activeKey ? state.sessions[state.activeKey] : undefined;
                if (!active?.appId) {
                  toast(t("Open a chat before previewing a context overflow."));
                  return;
                }
                void api.previewOverflow(active.appId);
              },
            },
          ] satisfies PaletteAction[])
        : []),
    ];
  }, [
    boot,
    load,
    handleClone,
    handleCompact,
    handleNewChat,
    handleOpenProject,
    openCompactFocus,
    openSlim,
    choosePalette,
    requestFind,
    requestReplyJump,
  ]);

  if (fatal) {
    return (
      <div className="flex h-full items-center justify-center bg-canvas p-8">
        <div className="w-full max-w-[440px] rounded-xl border border-border bg-surface p-6">
          <BrandMark size={34} />
          <h1 className="mt-4 text-title font-semibold">{t("brandy could not start")}</h1>
          <p className="mt-2 text-label leading-5 text-subtle">{fatal}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-5 h-8 rounded-md border border-border px-3 text-label hover:bg-surface-2"
          >
            {t("Try again")}
          </button>
        </div>
      </div>
    );
  }

  if (!boot) {
    return (
      <div className="flex h-full items-center justify-center bg-canvas">
        <div className="flex items-center gap-3 text-label text-subtle">
          <BrandMark size={30} />
          <span className="pulse-soft">{t("Starting brandy…")}</span>
        </div>
      </div>
    );
  }

  const state = active?.dialogs.length
    ? "needs-input"
    : active?.status === "error" || active?.status === "exited"
      ? "error"
      : active?.streaming
        ? "working"
        : active?.status === "loading"
          ? "working"
          : boot.pi.found && !boot.pi.compatible
            ? "error"
            : "idle";
  const running = Boolean(active?.streaming);
  const planReply = planCandidate(active);
  const planReplyText = active && planReply ? planText(active.entries, planReply) : null;
  const permission = composerPermission({
    session: active ?? undefined,
    guard: boot.guard,
    defaultPolicy: boot.settings.permissions.policy,
    blankMode,
  });
  const onPermissionMode = !active
    ? setBlankMode
    : permission.editable
      ? (mode: PermissionPolicy) =>
          void useChat
            .getState()
            .setPermissionMode(active.key, mode)
            .catch((err) => toast.error(err instanceof Error ? err.message : String(err)))
      : undefined;
  const composerDraft = active ? active.draft : blankDraft.text;
  const setComposerDraft = (text: string) => {
    if (activeKey) useChat.getState().setDraft(activeKey, text);
    else setBlankDraft((current) => ({ ...current, text }));
  };
  const emptyState = (
    <div className="h-full overflow-y-auto scroll-thin">
      <EmptyState
        workspace={selected}
        uiFontSize={boot.settings.uiFontSize}
        onStarter={(prompt) => setComposerDraft(prompt)}
      />
    </div>
  );

  return (
    <div
      ref={rootRef}
      data-layout-stage={layoutStage ?? undefined}
      className="relative flex h-full bg-canvas text-fg"
    >
      {sidebarOpen ? (
        <FocusReturn
          onLeave={leaveSidebar}
          initialFocus={
            layoutStage === 2
              ? (root) => panelStart(root, 'aside [role="tree"] [tabindex="0"]')
              : undefined
          }
        >
          <button
            type="button"
            className="sidebar-scrim"
            aria-label={t("Hide sidebar")}
            onClick={() => setSidebarOpen(false)}
          />
          <div className="sidebar-shell">
            <ErrorBoundary
              region="sidebar"
              fallback={({ reset, repeated }) => (
                <PanelErrorFallback
                  reset={reset}
                  repeated={repeated}
                  onClose={() => setSidebarOpen(false)}
                  closeLabel={t("Hide sidebar")}
                  className="w-64 border-r border-border"
                />
              )}
            >
              <Sidebar
                boot={boot}
                selected={displayWorkspace}
                onSelect={(ws) => {
                  closeSidebarIfOverlay();
                  selectWorkspace(ws);
                }}
                onNewChat={() => {
                  closeSidebarIfOverlay(true);
                  void handleNewChat();
                }}
                onOpenProject={() => {
                  closeSidebarIfOverlay();
                  void handleOpenProject();
                }}
                onSettings={() => {
                  closeSidebarIfOverlay();
                  setSettingsOpen(true);
                }}
                companions={
                  <CompanionSection
                    list={companionList}
                    onCreate={() => setCompanionEditor({ companion: null })}
                    onStart={(companion) => {
                      closeSidebarIfOverlay(true);
                      void handleNewChat(companion);
                    }}
                    onEdit={(companion) => setCompanionEditor({ companion })}
                    onRetry={() => {
                      void api
                        .retryCompanionMigration(selected?.path ?? "")
                        .then(replaceCompanions)
                        .catch((err) =>
                          toast.error(err instanceof Error ? err.message : String(err)),
                        );
                    }}
                    onReset={() => {
                      void api
                        .resetCompanionIndex(selected?.path ?? "")
                        .then(replaceCompanions)
                        .catch((err) =>
                          toast.error(err instanceof Error ? err.message : String(err)),
                        );
                    }}
                  />
                }
                companionProfiles={companionList?.known ?? null}
                projectSessions={projectSessions}
                openSessions={openSessions}
                activeKey={activeKey}
                onOpenSummary={(summary) => {
                  closeSidebarIfOverlay(true);
                  void handleOpenSummary(summary);
                }}
                onDeleteSession={(path) => setDeleteTargets([path])}
                onDeleteSessions={(paths) => setDeleteTargets(paths)}
                onSelectOpen={(key) => {
                  closeSidebarIfOverlay(true);
                  const focus = beginSessionFocus();
                  const s = useChat.getState().sessions[key];
                  if (s) {
                    setSelected(workspaceAt(s.cwd, boot.recents));
                  }
                  focus.select(() => useChat.getState().setActive(key));
                }}
              />
            </ErrorBoundary>
          </div>
        </FocusReturn>
      ) : null}

      <main className="flex min-w-0 flex-1 flex-col">
        <ErrorBoundary
          region="top-bar"
          fallback={({ reset, repeated }) => (
            <PanelErrorFallback
              reset={reset}
              repeated={repeated}
              className="h-auto shrink-0 border-b border-border"
            />
          )}
        >
          <TopBar
            workspace={displayWorkspace}
            title={active ? sessionTitle(active) : t("New chat")}
            state={state}
            rightOpen={rightOpen}
            sidebarOpen={sidebarOpen}
            uiFontSize={boot.settings.uiFontSize}
            preview={!insideShell}
            sessionActions={
              active ? (
                <>
                  {activeCompanion ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={<Button variant="outline" size="sm" className="max-w-36 px-1.5" />}
                        aria-label={t("Edit companion {name}", { name: activeCompanion.name })}
                        disabled={!activeEditable}
                        onClick={() => {
                          if (activeEditable) setCompanionEditor({ companion: activeEditable });
                        }}
                      >
                        <Sparkles data-icon="inline-start" aria-hidden />
                        <span className="hidden truncate group-data-[topbar-stage=0]/topbar:inline">
                          {activeCompanion.name}
                        </span>
                      </TooltipTrigger>
                      <TooltipContent>
                        {t("Edit companion {name}", { name: activeCompanion.name })}
                      </TooltipContent>
                    </Tooltip>
                  ) : null}
                  <SessionActions
                    onRename={() => setRenameOpen(true)}
                    onClone={() => void handleClone()}
                    onTree={() => setTreeOpen(true)}
                    onCompact={() => void handleCompact()}
                    onCompactFocus={openCompactFocus}
                    onSlim={openSlim}
                    onExport={() => void handleExport()}
                    onReveal={() => void handleReveal()}
                    onClose={() => void useChat.getState().close(active.key)}
                    onDelete={() => active?.path && setDeleteTargets([active.path])}
                  />
                </>
              ) : undefined
            }
            onPalette={() => setPaletteOpen(true)}
            onToggleRight={toggleRight}
            onToggleSidebar={toggleSidebar}
          />
        </ErrorBoundary>
        <div className="flex min-h-0 flex-1">
          <section className="flex min-w-0 flex-1 flex-col">
            {!boot.pi.checking && !boot.pi.compatible ? (
              <div className="flex items-start gap-2 border-b border-warning/25 bg-warning/5 px-4 py-2.5 text-label leading-5 text-warning">
                <AlertCircle size={13} className="mt-0.5 shrink-0" />
                <span className="min-w-0 flex-1">
                  {boot.pi.found
                    ? boot.pi.error || `pi ${boot.pi.version} is outside the supported range.`
                    : t("pi was not found. Install pi to use brandy.")}
                </span>
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  className="shrink-0 rounded border border-warning/30 px-2 py-0.5 text-micro hover:bg-warning/10"
                >
                  {t("Locate pi")}
                </button>
                <button
                  type="button"
                  onClick={() => void api.openExternal("https://pi.dev/docs/latest/quickstart")}
                  className="shrink-0 rounded border border-warning/30 px-2 py-0.5 text-micro hover:bg-warning/10"
                >
                  {t("Install guide")}
                </button>
              </div>
            ) : null}
            {active?.error ? (
              <SessionErrorBanner
                error={active.error}
                // Compact context needs a running pi.
                source={active.status === "ready" ? active.errorSource : undefined}
                busy={active.compacting || active.streaming}
                onCompact={() => void handleCompact()}
                onDismiss={() => useChat.getState().dismissError(active.key)}
                onClose={() => void useChat.getState().close(active.key)}
              />
            ) : null}
            <div className="min-h-0 flex-1 overflow-hidden">
              {active && active.status === "ready" && active.models.length === 0 ? (
                <div className="flex items-center gap-2 border-b border-brand/20 bg-brand-soft/40 px-4 py-2 text-label text-subtle">
                  {boot.loginSupported ? (
                    <>
                      <span className="min-w-0 flex-1">
                        {t("No models are available. Connect a provider in pi to start.")}
                      </span>
                      <button
                        type="button"
                        onClick={() => setLoginOpen(true)}
                        className="shrink-0 rounded-md border border-brand/30 bg-surface px-2 py-1 text-micro text-brand-ink hover:bg-surface-2"
                      >
                        {t("Connect")}
                      </button>
                    </>
                  ) : (
                    <LoginUnsupportedNote className="min-w-0 flex-1" />
                  )}
                </div>
              ) : null}
              {active ? (
                <ActiveTranscript session={active} empty={emptyState}>
                  {(items) => (
                    <ErrorBoundary
                      region="transcript"
                      resetKeys={[active.key]}
                      fallback={({ reset, repeated }) => (
                        <PanelErrorFallback reset={reset} repeated={repeated} />
                      )}
                    >
                      <SessionTranscript
                        key={active.path || active.key}
                        session={active}
                        items={items}
                        uiFontSize={boot.settings.uiFontSize}
                        findSignal={findSignal}
                        replyJump={replyJump}
                        onAnnounce={announceJump}
                        onFork={forkEntry}
                        onDelete={canEditMessages(active) ? requestDelete : undefined}
                        onRestore={canEditMessages(active) ? restoreDeleted : undefined}
                        onLoadEarlier={loadEarlier}
                      />
                    </ErrorBoundary>
                  )}
                </ActiveTranscript>
              ) : (
                emptyState
              )}
            </div>
            {active ? (
              <ErrorBoundary
                region="status-rail"
                resetKeys={[active.statuses, active.widgets]}
                // Extension status is decorative; the error is still recorded.
                fallback={() => null}
              >
                <ExtensionStatusRail
                  statuses={active.statuses}
                  widgets={active.widgets}
                  showWidgets={boot.settings.showWidgets}
                />
              </ErrorBoundary>
            ) : null}
            {active &&
            (active.queues.steering.length > 0 ||
              active.queues.followUp.length > 0 ||
              active.retry ||
              active.compacting) ? (
              <ErrorBoundary
                region="queue"
                resetKeys={[active.queues, active.retry, active.compacting]}
                fallback={({ reset, repeated }) => (
                  <div className="mx-auto w-full max-w-chat px-5 pb-1">
                    <InlineErrorFallback
                      message={t("Could not show queued messages")}
                      reset={reset}
                      repeated={repeated}
                    />
                  </div>
                )}
              >
                <QueuedMessages
                  queues={active.queues}
                  retry={active.retry}
                  cancelling={active.retryCancelling}
                  compacting={active.compacting}
                  compactionReason={active.compactionReason}
                  onEdit={() => {
                    void useChat
                      .getState()
                      .takeQueue(active.key)
                      .then(() => focusComposer());
                  }}
                  onStopRetry={() => void useChat.getState().abortRetry(active.key)}
                />
              </ErrorBoundary>
            ) : null}
            <div data-dock-slot className="contents">
              <SessionAnnouncer
                sessionKey={active?.key ?? null}
                request={active?.dialogs[0]}
                plan={planReply}
                streaming={running}
                failed={Boolean(
                  active?.error || active?.status === "error" || active?.status === "exited",
                )}
                compacting={active?.compacting ?? false}
                compactionReason={active?.compactionReason}
                notice={jumpNotice}
              />
              {active && active.dialogs[0] ? (
                <DialogDockBoundary
                  key={active.dialogs[0].id}
                  dialog={active.dialogs[0]}
                  pending={active.dialogs.length}
                  onRespond={(response) =>
                    void useChat
                      .getState()
                      .respondDialog(active.key, active.dialogs[0]!.id, response)
                  }
                  onTimeout={() =>
                    useChat.getState().dismissDialog(active.key, active.dialogs[0]!.id)
                  }
                />
              ) : null}
              {active && planReply ? (
                <ErrorBoundary
                  region="plan-approval"
                  resetKeys={[planReply]}
                  fallback={({ reset, repeated }) => (
                    <div className="mx-auto w-full max-w-chat px-5 pb-1">
                      <InlineErrorFallback
                        message={t("Could not show the plan approval")}
                        reset={reset}
                        repeated={repeated}
                      />
                    </div>
                  )}
                >
                  <PlanApprovalDock
                    key={planReply}
                    onApprove={() => useChat.getState().approvePlan(active.key, planReply)}
                    onReview={
                      planReplyText === null
                        ? undefined
                        : () =>
                            setPlanReviews((drafts) =>
                              openPlanReview(drafts, {
                                key: active.key,
                                entryId: planReply,
                                plan: planReplyText,
                              }),
                            )
                    }
                    onKeepPlanning={focusComposer}
                    onExit={() =>
                      void useChat
                        .getState()
                        .togglePlan(active.key)
                        .catch((err) =>
                          toast.error(err instanceof Error ? err.message : String(err)),
                        )
                    }
                  />
                </ErrorBoundary>
              ) : null}
            </div>
            <ErrorBoundary
              region="composer"
              fallback={({ reset, repeated }) => (
                <PanelErrorFallback
                  reset={reset}
                  repeated={repeated}
                  className="h-auto shrink-0 border-t border-border"
                />
              )}
            >
              <Composer
                draft={composerDraft}
                onDraft={setComposerDraft}
                onSubmit={() => void submit()}
                running={running}
                submitting={active?.submitting}
                held={active?.held ? (active.navigating ? "navigation" : "compaction") : undefined}
                onCancelHeld={() => active && useChat.getState().cancelHeld(active.key)}
                onStop={stop}
                disabled={!boot.pi.compatible || active?.status === "loading"}
                modelLabel={active?.model?.name ?? t("Choose model")}
                imageInput={active?.model?.input}
                thinking={active?.thinking}
                contextUsage={active?.stats?.contextUsage ?? null}
                contextBreakdown={
                  active?.context ? shownBreakdown(active.context, activeCompanion?.hide) : null
                }
                compacting={active?.compacting}
                onCompact={() => void handleCompact()}
                onCompactFocus={openCompactFocus}
                onSlim={openSlim}
                onContextOpen={() => {
                  const key = useChat.getState().activeKey;
                  if (key) void useChat.getState().refreshContext(key);
                }}
                onOpenModelPicker={() => setModelPickerOpen(true)}
                workspace={selected?.path}
                commands={active?.commands}
                attachments={active ? active.attachments : blankDraft.attachments}
                onAddAttachment={(a) => {
                  if (!activeKey) {
                    setBlankDraft((current) =>
                      current.attachments.some((item) => item.id === a.id)
                        ? current
                        : { ...current, attachments: [...current.attachments, a] },
                    );
                    return;
                  }
                  const chat = useChat.getState();
                  const target = chat.sessions[activeKey];
                  if (target && !target.replacement && target.path === active?.path) {
                    chat.addAttachment(activeKey, a);
                  }
                }}
                onRemoveAttachment={(id) => {
                  const key = useChat.getState().activeKey;
                  if (key) useChat.getState().removeAttachment(key, id);
                  else
                    setBlankDraft((current) => ({
                      ...current,
                      attachments: current.attachments.filter((item) => item.id !== id),
                    }));
                }}
                autoRead={reading.available ? reading.auto : undefined}
                onAutoRead={readAloud.setAuto}
                planMode={active?.statuses[PLAN_STATUS] === "plan"}
                permissionMode={permission.mode}
                permissionOff={permission.off}
                onPermissionMode={onPermissionMode}
                externalPlanCommand={
                  active?.commands.find((c) => /^plan(-mode)?$/i.test(c.name))?.name
                }
                sendOnEnter={boot.settings.sendOnEnter}
                loginSupported={boot.loginSupported}
                uiFontSize={boot.settings.uiFontSize}
                onTogglePlan={() => {
                  const key = useChat.getState().activeKey;
                  if (key)
                    void useChat
                      .getState()
                      .togglePlan(key)
                      .catch((err) =>
                        toast.error(err instanceof Error ? err.message : String(err)),
                      );
                }}
              />
            </ErrorBoundary>
          </section>
          {rightOpen ? (
            <FocusReturn
              onLeave={() => returnFocusTo(panelToggle("changes"))}
              initialFocus={
                layoutStage !== null && layoutStage >= 1
                  ? (root) =>
                      root.querySelector<HTMLElement>('[role="tablist"] [aria-selected="true"]')
                  : undefined
              }
            >
              {layoutStage !== null && layoutStage >= 1 ? (
                <FocusReturn onLeave={() => returnFocusTo(panelToggle("changes"))}>
                  <button
                    type="button"
                    className="right-scrim"
                    aria-label={t("Close panel")}
                    onClick={() => setRightOpen(false)}
                  />
                </FocusReturn>
              ) : null}
              <div className="right-shell">
                <ErrorBoundary
                  region="right-panel"
                  resetKeys={[displayWorkspace?.path, active?.key]}
                  fallback={({ reset, repeated }) => (
                    <PanelErrorFallback
                      reset={reset}
                      repeated={repeated}
                      onClose={() => setRightOpen(false)}
                      closeLabel={t("Close panel")}
                      className="border-l border-border bg-surface"
                    />
                  )}
                >
                  <RightPanel
                    workspace={displayWorkspace}
                    session={active}
                    onLoadEarlier={loadEarlier}
                    onClose={() => setRightOpen(false)}
                    trustRevision={trustRevision}
                    onRequestTrust={() => {
                      if (displayWorkspace) void requestTrust(displayWorkspace.path);
                    }}
                  />
                </ErrorBoundary>
              </div>
            </FocusReturn>
          ) : null}
        </div>
      </main>

      <DialogBoundary region="command-palette" open={paletteOpen} onOpenChange={setPaletteOpen}>
        <CommandPalette
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          actions={actions}
          workspace={displayWorkspace?.path}
          onOpenSession={(summary) => void handleOpenSummary(summary)}
        />
      </DialogBoundary>
      <DialogBoundary
        region="companion"
        open={!!companionEditor}
        onOpenChange={(next) => {
          if (!next) setCompanionEditor(null);
        }}
      >
        {companionEditor ? (
          <CompanionDialog
            key={companionEditor.companion?.path ?? "new"}
            companion={companionEditor.companion}
            onClose={() => setCompanionEditor(null)}
            onSave={saveCompanion}
            onDelete={deleteCompanion}
          />
        ) : null}
      </DialogBoundary>
      <DialogBoundary
        region="settings"
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        kind="config"
      >
        <SettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          boot={boot}
          theme={theme}
          onTheme={(t) => void chooseTheme(t)}
          palette={colorPalette}
          onPalette={(p) => void choosePalette(p)}
          onReload={() => void load()}
          onMCP={() => {
            setSettingsOpen(false);
            setMCPOpen(true);
          }}
          onLogin={() => {
            setSettingsOpen(false);
            setLoginOpen(true);
          }}
          workspace={displayWorkspace?.path}
          confirmedHash={piConfigHash}
          onConfirmed={setPiConfigHash}
          onProvidersChanged={() => void useChat.getState().refreshAllModels()}
        />
      </DialogBoundary>
      <DialogBoundary
        region="pi-config"
        open={piConfigOpen}
        onOpenChange={setPiConfigOpen}
        kind="config"
      >
        <PiConfigDialog
          open={piConfigOpen}
          onOpenChange={setPiConfigOpen}
          workspace={displayWorkspace?.path}
          confirmedHash={piConfigHash}
          onConfirmed={setPiConfigHash}
          onProvidersChanged={() => void useChat.getState().refreshAllModels()}
          onOpenMCP={() => {
            setPiConfigOpen(false);
            setMCPOpen(true);
          }}
          loginSupported={boot.loginSupported}
          onLogin={() => {
            setPiConfigOpen(false);
            setLoginOpen(true);
          }}
        />
      </DialogBoundary>
      <DialogBoundary region="mcp" open={mcpOpen} onOpenChange={setMCPOpen} kind="config">
        <MCPDialog open={mcpOpen} onOpenChange={setMCPOpen} workspace={displayWorkspace?.path} />
      </DialogBoundary>
      <DialogBoundary region="worktree" open={worktreeOpen} onOpenChange={setWorktreeOpen}>
        <WorktreeDialog
          open={worktreeOpen}
          onOpenChange={setWorktreeOpen}
          workspace={displayWorkspace?.path}
          onOpen={(path) => {
            setWorktreeOpen(false);
            void handleOpenPath(path);
          }}
          trustRevision={trustRevision}
          onRequestTrust={() => {
            const path = displayWorkspace?.path;
            if (!path) return;
            // Close first so the two dialogs never stack, then reopen it.
            setWorktreeOpen(false);
            void requestTrust(path, () => setWorktreeOpen(true));
          }}
        />
      </DialogBoundary>
      <DialogBoundary region="login" open={loginOpen} onOpenChange={setLoginOpen}>
        <Suspense fallback={null}>
          <LoginDialog
            open={loginOpen}
            onOpenChange={setLoginOpen}
            codeFontSize={boot.settings.codeFontSize}
            onDone={() => {
              void load();
              void useChat
                .getState()
                .refreshAllModels()
                .catch(() => {});
            }}
          />
        </Suspense>
      </DialogBoundary>
      <DialogBoundary
        region="confirm-delete-message"
        open={messageDelete !== null}
        onOpenChange={(next) => {
          if (!next && !deletingMessage) setMessageDelete(null);
        }}
      >
        <DeleteMessageDialog
          request={messageDelete}
          busy={deletingMessage}
          onCancel={() => setMessageDelete(null)}
          onConfirm={confirmDelete}
        />
      </DialogBoundary>
      <DialogBoundary
        region="confirm-delete"
        open={deleteTargets.length > 0}
        onOpenChange={(next) => {
          if (!next && !deleting) setDeleteTargets([]);
        }}
      >
        <ConfirmDialog
          open={deleteTargets.length > 0}
          onOpenChange={(next) => {
            if (!next && deleting) return;
            if (!next) setDeleteTargets([]);
          }}
          busy={deleting}
          title={
            deleteTargets.length > 1
              ? t("Delete {count} sessions?", { count: deleteTargets.length })
              : t("Delete this session?")
          }
          message={
            deleteTargets.length > 1
              ? t("The session files move to the Trash. Your project files are untouched.")
              : t("The session file moves to the Trash. Your project files are untouched.")
          }
          confirmLabel={t("Move to Trash")}
          danger
          onConfirm={async () => {
            if (deleting) return;
            setDeleting(true);
            const targets = [...deleteTargets];
            let deleted = 0;
            let failed = 0;
            let firstError = "";
            try {
              const live = Object.values(useChat.getState().sessions).filter(
                (item) => item.path && targets.includes(item.path),
              );
              await Promise.all(
                live.map(async (item) => {
                  try {
                    await useChat.getState().close(item.key);
                  } catch (err) {
                    if (!firstError) firstError = err instanceof Error ? err.message : String(err);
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
                  if (!firstError) firstError = err instanceof Error ? err.message : String(err);
                }
              }
              if (failed > 0) {
                toast.error(
                  t(
                    failed === 1
                      ? "Session was not deleted."
                      : "{count} sessions were not deleted.",
                    { count: failed },
                  ),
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
            } finally {
              setDeleting(false);
              setDeleteTargets([]);
              void refreshProjectSessions();
            }
          }}
        />
      </DialogBoundary>
      <DialogBoundary region="session-tree" open={treeOpen} onOpenChange={setTreeOpen}>
        <SessionTreeDialog
          open={treeOpen}
          onOpenChange={setTreeOpen}
          sessionId={active?.appId}
          onNavigate={handleNavigate}
          onClone={handleClone}
        />
      </DialogBoundary>
      <DialogBoundary
        region="trust"
        open={trustOpen}
        onOpenChange={(open) => {
          if (!open) settleTrust(false);
        }}
      >
        <TrustDialog
          info={trustInfo}
          open={trustOpen}
          onOpenChange={(open) => {
            if (!open) settleTrust(false);
          }}
          onChoose={(trusted) => void chooseTrust(trusted)}
        />
      </DialogBoundary>
      <DialogBoundary
        region="model-picker"
        open={modelPickerOpen}
        onOpenChange={setModelPickerOpen}
        kind="config"
      >
        <ModelPickerDialog
          open={modelPickerOpen}
          onOpenChange={setModelPickerOpen}
          session={active}
          loginSupported={boot.loginSupported}
          onConnect={() => {
            setModelPickerOpen(false);
            setLoginOpen(true);
          }}
          onChooseModel={async (model) => {
            const key = useChat.getState().activeKey;
            if (key) await useChat.getState().chooseModel(key, model);
          }}
          onChooseThinking={async (level) => {
            const key = useChat.getState().activeKey;
            if (key) await useChat.getState().chooseThinking(key, level);
          }}
          onToggleAutoCompaction={async (enabled) => {
            const key = useChat.getState().activeKey;
            if (key) await useChat.getState().setAutoCompaction(key, enabled);
          }}
          onRefresh={async () => {
            const key = useChat.getState().activeKey;
            if (key) await useChat.getState().refreshModels(key);
          }}
        />
      </DialogBoundary>
      <PlanReviewDialogs
        drafts={planReviews}
        onOpenChange={planReviewOpenChange}
        onGone={planReviewGone}
      />
      <DialogBoundary
        region="compact-focus"
        open={compactFocusKey !== null}
        onOpenChange={(open) => {
          if (!open) closeCompactFocus();
        }}
      >
        <SessionCompactFocusDialog
          sessionKey={compactFocusKey}
          onClose={closeCompactFocus}
          onCompact={(key, focus) => void handleCompact(focus, key)}
        />
      </DialogBoundary>
      <DialogBoundary
        region="slim-context"
        open={slimKey !== null}
        onOpenChange={(open) => {
          if (!open) closeSlim();
        }}
      >
        <SessionSlimContextDialog
          sessionKey={slimKey}
          onClose={closeSlim}
          onSlim={(key, keep) => void handleSlim(key, keep)}
        />
      </DialogBoundary>
      <DialogBoundary region="rename" open={renameOpen} onOpenChange={setRenameOpen}>
        <RenameDialog
          open={renameOpen}
          onOpenChange={setRenameOpen}
          initial={active?.name ?? ""}
          placeholder={active ? sessionTitle(active) : undefined}
          onSave={handleRename}
        />
      </DialogBoundary>
      <ErrorBoundary region="toaster" fallback={() => null}>
        <Toaster />
      </ErrorBoundary>
    </div>
  );
}
