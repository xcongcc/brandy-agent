import { useCallback, useEffect, useState } from "react";

import type { DeleteRequest } from "../components/DeletedMessages";
import {
  dropPlanReview,
  type PlanReviewTarget,
  setPlanReviewOpen,
} from "../components/PlanReviewDialog";
import { composerField, returnFocusTo } from "../lib/focus-return";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import type { Bootstrap } from "../lib/types";
import type { Companion } from "../mygo";
import { useChat } from "../store/chat";
import type { CommandDialog } from "./commands";

/**
 * Which of the window's dialogs are open, and what each holds. The compact
 * focus and slim dialogs keep the chat they opened for; the delete
 * confirmations hold their targets and busy state; plan review keeps one
 * draft per chat and offered plan, at most one of them open. The pi
 * configuration hash the dialogs confirm starts from the bootstrap.
 */
export function useAppDialogs(boot: Bootstrap | null) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [companionEditor, setCompanionEditor] = useState<{ companion: Companion | null } | null>(
    null,
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mcpOpen, setMCPOpen] = useState(false);
  const [piConfigOpen, setPiConfigOpen] = useState(false);
  const [piConfigHash, setPiConfigHash] = useState("");
  useEffect(() => {
    if (boot) setPiConfigHash(boot.settings.piConfigHash ?? "");
  }, [boot?.settings.piConfigHash, boot]);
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
  const [loginOpen, setLoginOpen] = useState(false);
  const [deleteTargets, setDeleteTargets] = useState<string[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [messageDelete, setMessageDelete] = useState<DeleteRequest | null>(null);
  const [deletingMessage, setDeletingMessage] = useState(false);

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

  /** Opens a dialog a command names. */
  const open = useCallback((dialog: CommandDialog) => {
    const setOpen = {
      palette: setPaletteOpen,
      settings: setSettingsOpen,
      sessionTree: setTreeOpen,
      rename: setRenameOpen,
      modelPicker: setModelPickerOpen,
      worktrees: setWorktreeOpen,
      login: setLoginOpen,
      piConfig: setPiConfigOpen,
      mcp: setMCPOpen,
    }[dialog];
    setOpen(true);
  }, []);
  const openPiConfig = useCallback(() => setPiConfigOpen(true), []);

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

  return {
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
    openPiConfig,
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
    openCompactFocus,
    slimKey,
    closeSlim,
    openSlim,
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
    requestDelete,
    confirmDelete,
    planReviews,
    setPlanReviews,
    planReviewOpenChange,
    planReviewGone,
    open,
  };
}

export type AppDialogState = ReturnType<typeof useAppDialogs>;
