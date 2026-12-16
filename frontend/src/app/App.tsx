import { Sparkles } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  useState,
  type CSSProperties,
} from "react";

import { BrandMark } from "../components/BrandMark";
import { PanelResizer } from "../components/PanelResizer";
import { CompanionSection } from "../components/CompanionSection";
import { ErrorBoundary, PanelErrorFallback } from "../components/ErrorBoundary";
import { RightPanel } from "../components/RightPanel";
import { SessionActions } from "../components/SessionActions";
import { Sidebar } from "../components/Sidebar";
import { TopBar } from "../components/TopBar";
import { Button } from "../components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/ui/tooltip";
import { api, insideShell } from "../lib/api";
import { useCompanionList } from "../lib/companion-list";
import { returnFocusTo } from "../lib/focus-return";
import { t } from "../lib/i18n";
import { RIGHT_PANEL_ID, SIDEBAR_ID } from "../lib/panel-widths";
import { workspaceAt } from "../lib/paths";
import { useProjectSessions } from "../lib/project-sessions";
import { readAloud } from "../lib/read-aloud";
import { sessionTitle } from "../lib/session-title";
import { Toaster, toast } from "../lib/toast";
import type { Workspace } from "../lib/types";
import { useChat } from "../store/chat";
import { useSessionShells } from "../store/session-shell";
import { AppDialogs } from "./AppDialogs";
import { ChatArea } from "./ChatArea";
import { ChangesShell, SidebarShell } from "./PanelShells";
import { useAppBoot, useExternalLinks, usePiConfigReview } from "./use-app-boot";
import { useAppDialogs } from "./use-app-dialogs";
import { panelToggle, useAppPanels } from "./use-app-panels";
import { useCommandWiring } from "./use-command-wiring";
import { useProjectTrust } from "./use-project-trust";
import { useRunNotifications, useSessionActions } from "./use-session-actions";
import { useSessionFocus } from "./use-session-focus";
import {
  readSessionDeepLink,
  useRestoreOpenSessions,
  useSessionDeepLink,
} from "./use-session-restore";

/**
 * The window: it wires startup (`use-app-boot`), project trust, the panels,
 * session orchestration, the dialogs, and the command table together and lays
 * out the sidebar, the top bar, the chat area, and the changes panel.
 */
export function App() {
  const [selected, setSelected] = useState<Workspace | null>(null);
  const [deepLink] = useState(readSessionDeepLink);
  // The new-chat draft and mode live in the store so a remount keeps them.
  const blankDraft = useChat((s) => s.blankDraft);
  const setBlankDraft = useChat((s) => s.setBlankDraft);
  const blankMode = useChat((s) => s.blankMode);
  const setBlankMode = useChat((s) => s.setBlankMode);
  const selectedPath = useRef(selected?.path);
  useLayoutEffect(() => {
    selectedPath.current = selected?.path;
  }, [selected?.path]);
  const {
    boot,
    fatal,
    load,
    theme,
    colorPalette,
    chooseTheme,
    choosePalette,
    panelWidths,
    choosePanelWidth,
  } = useAppBoot(setSelected);
  const { begin: beginSessionFocus, restoreOverlay } = useSessionFocus();
  const {
    rootRef,
    layoutStage,
    sidebarOpen,
    rightOpen,
    setSidebarOpen,
    setRightOpen,
    toggleSidebar,
    toggleRight,
    closeSidebarIfOverlay,
    leaveSidebar,
  } = useAppPanels(boot?.settings.uiFontSize, panelWidths, restoreOverlay);
  const dialogs = useAppDialogs(boot);
  const { setCompanionEditor, setSettingsOpen, setRenameOpen, setTreeOpen, setDeleteTargets } =
    dialogs;
  // What a reply jump reports to the session announcer; a new object each time.
  const [jumpNotice, setJumpNotice] = useState<{ text: string } | null>(null);
  const announceJump = useCallback((text: string) => setJumpNotice({ text }), []);
  const trust = useProjectTrust();
  const {
    list: companionList,
    refresh: refreshCompanions,
    replace: replaceCompanions,
  } = useCompanionList(selected?.path ?? "", trust.trustRevision, Boolean(boot));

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

  usePiConfigReview(boot, selected?.path, dialogs.openPiConfig);
  useSessionDeepLink(boot, setSelected, deepLink);
  useRunNotifications(sessions, Boolean(boot?.settings.notifications));
  useExternalLinks();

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

  const session = useSessionActions({
    boot,
    selected,
    setSelected,
    selectedPath,
    activeKey,
    blankDraft,
    setBlankDraft,
    blankMode,
    setBlankMode,
    ensureTrust: trust.ensureTrust,
    load,
    refreshProjectSessions,
    refreshCompanions,
    beginSessionFocus,
  });
  useRestoreOpenSessions(
    boot,
    setSelected,
    trust.ensureTrust,
    refreshProjectSessions,
    Boolean(deepLink.session),
  );

  const { actions, findSignal, replyJump } = useCommandWiring({
    boot,
    activeKey,
    open: dialogs.open,
    newChat: session.handleNewChat,
    openProject: session.handleOpenProject,
    toggleSidebar,
    toggleChanges: toggleRight,
    stop: session.stop,
    compact: session.handleCompact,
    compactFocus: dialogs.openCompactFocus,
    slimContext: dialogs.openSlim,
    cloneBranch: session.handleClone,
    exportHtml: session.handleExport,
    revealSession: session.handleReveal,
    choosePalette,
    reload: load,
    previewTrust: trust.previewTrust,
  });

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
  const sidebarDocked = sidebarOpen && layoutStage !== null && layoutStage < 2;
  const rightDocked = rightOpen && layoutStage === 0;

  return (
    <div
      ref={rootRef}
      data-layout-stage={layoutStage ?? undefined}
      className="relative flex h-full bg-canvas text-fg"
      style={
        {
          "--sidebar-width": `${panelWidths.sidebar}px`,
          "--right-width": `${panelWidths.right}px`,
        } as CSSProperties
      }
    >
      {sidebarOpen ? (
        <SidebarShell
          layoutStage={layoutStage}
          onLeave={leaveSidebar}
          onClose={() => setSidebarOpen(false)}
          resizer={
            sidebarDocked ? (
              <PanelResizer
                panel="sidebar"
                label={t("Resize sidebar")}
                controls={SIDEBAR_ID}
                widths={panelWidths}
                otherDocked={rightDocked}
                onCommit={(width) => void choosePanelWidth("sidebar", width)}
                onLeave={() => returnFocusTo(panelToggle("sidebar"))}
              />
            ) : null
          }
        >
          <Sidebar
            boot={boot}
            selected={displayWorkspace}
            onSelect={(ws) => {
              closeSidebarIfOverlay();
              session.selectWorkspace(ws);
            }}
            onNewChat={() => {
              closeSidebarIfOverlay(true);
              void session.handleNewChat();
            }}
            onOpenProject={() => {
              closeSidebarIfOverlay();
              void session.handleOpenProject();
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
                  void session.handleNewChat(companion);
                }}
                onEdit={(companion) => setCompanionEditor({ companion })}
                onRetry={() => {
                  void api
                    .retryCompanionMigration(selected?.path ?? "")
                    .then(replaceCompanions)
                    .catch((err) => toast.error(err instanceof Error ? err.message : String(err)));
                }}
                onReset={() => {
                  void api
                    .resetCompanionIndex(selected?.path ?? "")
                    .then(replaceCompanions)
                    .catch((err) => toast.error(err instanceof Error ? err.message : String(err)));
                }}
              />
            }
            companionProfiles={companionList?.known ?? null}
            projectSessions={projectSessions}
            openSessions={openSessions}
            activeKey={activeKey}
            onOpenSummary={(summary) => {
              closeSidebarIfOverlay(true);
              void session.handleOpenSummary(summary);
            }}
            onDeleteSession={(path) => setDeleteTargets([path])}
            onDeleteSessions={(paths) => setDeleteTargets(paths)}
            onSelectOpen={(key) => {
              closeSidebarIfOverlay(true);
              void session.selectOpenSession(key);
            }}
          />
        </SidebarShell>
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
                    onClone={() => void session.handleClone()}
                    onTree={() => setTreeOpen(true)}
                    onCompact={() => void session.handleCompact()}
                    onCompactFocus={dialogs.openCompactFocus}
                    onSlim={dialogs.openSlim}
                    onExport={() => void session.handleExport()}
                    onReveal={() => void session.handleReveal()}
                    onClose={() => void useChat.getState().close(active.key)}
                    onDelete={() => active?.path && setDeleteTargets([active.path])}
                  />
                </>
              ) : undefined
            }
            onPalette={() => dialogs.setPaletteOpen(true)}
            onToggleRight={toggleRight}
            onToggleSidebar={toggleSidebar}
          />
        </ErrorBoundary>
        <div className="flex min-h-0 flex-1">
          <ChatArea
            boot={boot}
            activeKey={activeKey}
            active={active}
            companionHide={activeCompanion?.hide}
            selected={selected}
            blankDraft={blankDraft}
            setBlankDraft={setBlankDraft}
            blankMode={blankMode}
            setBlankMode={setBlankMode}
            reading={reading}
            findSignal={findSignal}
            replyJump={replyJump}
            jumpNotice={jumpNotice}
            onAnnounce={announceJump}
            session={session}
            dialogs={dialogs}
          />
          {rightOpen ? (
            <ChangesShell
              layoutStage={layoutStage}
              resetKeys={[displayWorkspace?.path, active?.key]}
              onClose={() => setRightOpen(false)}
              resizer={
                rightDocked ? (
                  <PanelResizer
                    panel="right"
                    label={t("Resize right panel")}
                    controls={RIGHT_PANEL_ID}
                    widths={panelWidths}
                    otherDocked={sidebarDocked}
                    onCommit={(width) => void choosePanelWidth("right", width)}
                    onLeave={() => returnFocusTo(panelToggle("changes"))}
                  />
                ) : null
              }
            >
              <RightPanel
                workspace={displayWorkspace}
                session={active}
                onLoadEarlier={session.loadEarlier}
                onClose={() => setRightOpen(false)}
                trustRevision={trust.trustRevision}
                onRequestTrust={() => {
                  if (displayWorkspace) void trust.requestTrust(displayWorkspace.path);
                }}
              />
            </ChangesShell>
          ) : null}
        </div>
      </main>

      <AppDialogs
        dialogs={dialogs}
        boot={boot}
        theme={theme}
        colorPalette={colorPalette}
        chooseTheme={chooseTheme}
        choosePalette={choosePalette}
        load={load}
        workspace={displayWorkspace?.path}
        project={selected?.path ?? ""}
        active={active}
        actions={actions}
        session={session}
        trust={trust}
        refreshProjectSessions={refreshProjectSessions}
        refreshCompanions={refreshCompanions}
      />
      <ErrorBoundary region="toaster" fallback={() => null}>
        <Toaster />
      </ErrorBoundary>
    </div>
  );
}
