import { lazy, Suspense } from "react";

import { CommandPalette, type PaletteAction } from "../components/CommandPalette";
import { SessionCompactFocusDialog } from "../components/CompactFocusDialog";
import { CompanionDialog, type CompanionForm } from "../components/CompanionDialog";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DeleteMessageDialog } from "../components/DeleteMessageDialog";
import { DialogBoundary } from "../components/ErrorBoundary";
import { MCPDialog } from "../components/MCPDialog";
import { ModelPickerDialog } from "../components/ModelPickerDialog";
import { PiConfigDialog } from "../components/PiConfigDialog";
import { PlanReviewDialogs } from "../components/PlanReviewDialog";
import { RenameDialog } from "../components/RenameDialog";
import { SessionTreeDialog } from "../components/SessionTreeDialog";
import { SettingsDialog } from "../components/SettingsDialog";
import { SessionSlimContextDialog } from "../components/SlimContextDialog";
import { TrustDialog } from "../components/TrustDialog";
import { WorktreeDialog } from "../components/WorktreeDialog";
import { api } from "../lib/api";
import { companionIdFor } from "../lib/companion-list";
import { t } from "../lib/i18n";
import { sessionTitle } from "../lib/session-title";
import type { Bootstrap, Palette, Theme } from "../lib/types";
import type { Companion } from "../mygo";
import { useChat } from "../store/chat";
import type { SessionShell } from "../store/session-shell";
import type { AppDialogState } from "./use-app-dialogs";
import type { ProjectTrust } from "./use-project-trust";
import { modelsChanged } from "./models-changed";
import { deleteSessionFiles, type SessionActions } from "./use-session-actions";

const LoginDialog = lazy(() =>
  import("../components/LoginDialog").then((m) => ({ default: m.LoginDialog })),
);

/** The window's dialogs, each in its own boundary; `dialogs` says which are open. */
export function AppDialogs({
  dialogs,
  boot,
  theme,
  colorPalette,
  chooseTheme,
  choosePalette,
  load,
  workspace,
  project,
  active,
  actions,
  session,
  trust,
  refreshProjectSessions,
  refreshCompanions,
}: {
  dialogs: AppDialogState;
  boot: Bootstrap;
  theme: Theme;
  colorPalette: Palette;
  chooseTheme: (theme: Theme) => Promise<void>;
  choosePalette: (palette: Palette) => Promise<void>;
  load: () => Promise<void>;
  /** The project shown (the active chat's, else the selected one). */
  workspace: string | undefined;
  /** The selected project, where companions are saved. */
  project: string;
  active: SessionShell | null;
  actions: PaletteAction[];
  session: SessionActions;
  trust: ProjectTrust;
  refreshProjectSessions: () => Promise<unknown>;
  refreshCompanions: () => Promise<unknown>;
}) {
  const {
    paletteOpen,
    setPaletteOpen,
    companionEditor,
    setCompanionEditor,
    settingsOpen,
    setSettingsOpen,
    mcpOpen,
    setMCPOpen,
    piConfigOpen,
    setPiConfigOpen,
    piConfigHash,
    setPiConfigHash,
    worktreeOpen,
    setWorktreeOpen,
    treeOpen,
    setTreeOpen,
    renameOpen,
    setRenameOpen,
    compactFocusKey,
    closeCompactFocus,
    slimKey,
    closeSlim,
    modelPickerOpen,
    setModelPickerOpen,
    loginOpen,
    setLoginOpen,
    deleteTargets,
    setDeleteTargets,
    deleting,
    setDeleting,
    messageDelete,
    setMessageDelete,
    deletingMessage,
    confirmDelete,
    planReviews,
    planReviewOpenChange,
    planReviewGone,
  } = dialogs;
  const { trustInfo, trustOpen, trustRevision, settleTrust, chooseTrust, requestTrust } = trust;

  const saveCompanion = async (form: CompanionForm) => {
    const current = companionEditor?.companion;
    await api.saveCompanion({
      id: current?.id ?? "",
      scope: current?.scope ?? "",
      file: current?.id ? "" : (current?.file ?? ""),
      revision: current?.revision ?? "",
      ...form,
      cwd: project,
    });
    await refreshCompanions();
  };

  const deleteCompanion = async (companion: Companion) => {
    await api.deleteCompanion(await companionIdFor(companion, project), project);
    await refreshCompanions();
  };

  return (
    <>
      <DialogBoundary region="command-palette" open={paletteOpen} onOpenChange={setPaletteOpen}>
        <CommandPalette
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          actions={actions}
          workspace={workspace}
          onOpenSession={(summary) => void session.handleOpenSummary(summary)}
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
          workspace={workspace}
          confirmedHash={piConfigHash}
          onConfirmed={setPiConfigHash}
          onProvidersChanged={() => void modelsChanged(boot.settings.compactAt, load)}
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
          workspace={workspace}
          confirmedHash={piConfigHash}
          onConfirmed={setPiConfigHash}
          onProvidersChanged={() => void modelsChanged(boot.settings.compactAt, load)}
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
        <MCPDialog open={mcpOpen} onOpenChange={setMCPOpen} workspace={workspace} />
      </DialogBoundary>
      <DialogBoundary region="worktree" open={worktreeOpen} onOpenChange={setWorktreeOpen}>
        <WorktreeDialog
          open={worktreeOpen}
          onOpenChange={setWorktreeOpen}
          workspace={workspace}
          onOpen={(path) => {
            setWorktreeOpen(false);
            void session.handleOpenPath(path);
          }}
          trustRevision={trustRevision}
          onRequestTrust={() => {
            const path = workspace;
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
              void modelsChanged(boot.settings.compactAt, load);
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
            try {
              await deleteSessionFiles([...deleteTargets]);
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
          onNavigate={session.handleNavigate}
          onClone={session.handleClone}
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
          onCompact={(key, focus) => void session.handleCompact(focus, key)}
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
          onSlim={(key, keep) => void session.handleSlim(key, keep)}
        />
      </DialogBoundary>
      <DialogBoundary region="rename" open={renameOpen} onOpenChange={setRenameOpen}>
        <RenameDialog
          open={renameOpen}
          onOpenChange={setRenameOpen}
          initial={active?.name ?? ""}
          placeholder={active ? sessionTitle(active) : undefined}
          onSave={session.handleRename}
        />
      </DialogBoundary>
    </>
  );
}
