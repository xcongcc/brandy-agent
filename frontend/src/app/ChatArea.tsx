import { AlertCircle } from "lucide-react";

import { ActiveTranscript } from "../components/ActiveTranscript";
import { Composer } from "../components/Composer";
import { DialogDockBoundary } from "../components/DialogDock";
import { EmptyState } from "../components/EmptyState";
import {
  ErrorBoundary,
  InlineErrorFallback,
  PanelErrorFallback,
} from "../components/ErrorBoundary";
import { ExtensionStatusRail } from "../components/ExtensionStatusRail";
import { LoginUnsupportedNote } from "../components/LoginUnsupported";
import { PlanApprovalDock } from "../components/PlanApprovalDock";
import { openPlanReview } from "../components/PlanReviewDialog";
import { QueuedMessages } from "../components/QueuedMessages";
import { SessionAnnouncer } from "../components/SessionAnnouncer";
import { SessionErrorBanner } from "../components/SessionErrorBanner";
import { SessionTranscript, type ReplyJumpRequest } from "../components/SessionTranscript";
import { api } from "../lib/api";
import { shownBreakdown } from "../lib/companion-hide";
import { focusComposer } from "../lib/focus-return";
import { t } from "../lib/i18n";
import { composerPermission } from "../lib/permission-mode";
import { planCandidate, PLAN_STATUS, planText } from "../lib/plan-approval";
import { readAloud, type ReadAloudState } from "../lib/read-aloud";
import { toast } from "../lib/toast";
import type { Bootstrap, PermissionPolicy, Workspace } from "../lib/types";
import { canEditMessages, useChat, type BlankDraft } from "../store/chat";
import type { SessionShell } from "../store/session-shell";
import type { AppDialogState } from "./use-app-dialogs";
import type { SessionActions } from "./use-session-actions";

/**
 * The chat column under the top bar: pi and session banners, the transcript
 * or the start page, extension status, queued messages, the dock slot (the
 * announcer, a pi request, plan approval), and the composer. It reads only
 * what App passes, so it renders exactly when App does.
 */
export function ChatArea({
  boot,
  activeKey,
  active,
  companionHide,
  selected,
  blankDraft,
  setBlankDraft,
  blankMode,
  setBlankMode,
  reading,
  findSignal,
  replyJump,
  jumpNotice,
  onAnnounce,
  session,
  dialogs,
}: {
  boot: Bootstrap;
  /** The store's active key; `active` is its shell, null while the store has none. */
  activeKey: string | null;
  active: SessionShell | null;
  /** The pi prompt sections the active chat's companion hides. */
  companionHide: readonly string[] | undefined;
  selected: Workspace | null;
  blankDraft: BlankDraft;
  setBlankDraft: (update: BlankDraft | ((current: BlankDraft) => BlankDraft)) => void;
  blankMode: PermissionPolicy | undefined;
  setBlankMode: (mode: PermissionPolicy | undefined) => void;
  reading: ReadAloudState;
  findSignal: number;
  replyJump: ReplyJumpRequest | null;
  jumpNotice: { text: string } | null;
  onAnnounce: (text: string) => void;
  session: SessionActions;
  dialogs: AppDialogState;
}) {
  const { submit, stop, handleCompact, forkEntry, restoreDeleted, loadEarlier } = session;
  const {
    setSettingsOpen,
    setLoginOpen,
    setModelPickerOpen,
    openCompactFocus,
    openSlim,
    requestDelete,
    setPlanReviews,
  } = dialogs;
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
                  onAnnounce={onAnnounce}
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
              void useChat.getState().respondDialog(active.key, active.dialogs[0]!.id, response)
            }
            onTimeout={() => useChat.getState().dismissDialog(active.key, active.dialogs[0]!.id)}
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
                  .catch((err) => toast.error(err instanceof Error ? err.message : String(err)))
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
          contextBreakdown={active?.context ? shownBreakdown(active.context, companionHide) : null}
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
          externalPlanCommand={active?.commands.find((c) => /^plan(-mode)?$/i.test(c.name))?.name}
          sendOnEnter={boot.settings.sendOnEnter}
          loginSupported={boot.loginSupported}
          uiFontSize={boot.settings.uiFontSize}
          onTogglePlan={() => {
            const key = useChat.getState().activeKey;
            if (key)
              void useChat
                .getState()
                .togglePlan(key)
                .catch((err) => toast.error(err instanceof Error ? err.message : String(err)));
          }}
        />
      </ErrorBoundary>
    </section>
  );
}
