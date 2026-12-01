import { FolderGit2, GitBranch, Loader2, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";

import * as Dialog from "@/components/ui/dialog-compat";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox";
import { TextInput } from "@/components/ui/field";
import { DialogHeader, DialogOverlay, DialogSurface } from "@/components/ui/dialog-shell";
import { api } from "../lib/api";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import type { Info as TrustInfo, Worktree } from "../mygo";
import { ConfirmDialog } from "./ConfirmDialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

export function WorktreeDialog({
  open,
  onOpenChange,
  workspace,
  onOpen,
  trustRevision = 0,
  onRequestTrust,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace?: string;
  onOpen: (path: string) => void;
  /** Changes whenever a trust decision is saved, so the list loads again. */
  trustRevision?: number;
  /** Closes this dialog, asks for trust, and reopens it. */
  onRequestTrust?: () => void;
}) {
  const [list, setList] = useState<Worktree[]>([]);
  const [trust, setTrust] = useState<TrustInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [path, setPath] = useState("");
  const [branch, setBranch] = useState("");
  const [createBranch, setCreateBranch] = useState(true);
  const [remove, setRemove] = useState<Worktree | null>(null);
  const [forceRemove, setForceRemove] = useState<{ worktree: Worktree; error: string } | null>(
    null,
  );

  // Git lists worktrees only in a trusted project; trust is read first.
  const load = async () => {
    if (!workspace) return;
    setLoading(true);
    try {
      const info = await api.workspaceTrust(workspace);
      setTrust(info);
      if (!info.gitAllowed || !info.gitRoot) {
        setList([]);
        return;
      }
      setList(await api.worktrees(workspace));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) void load();
    // load reads the workspace and has no stable identity by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, workspace, trustRevision]);

  const canRunGit = Boolean(trust?.gitAllowed && trust.gitRoot);

  // The list is read again whatever happened, because git may have created
  // the worktree before a later step failed.
  const add = async () => {
    if (!workspace || !path.trim()) return;
    try {
      const result = await api.addWorktree(workspace, path.trim(), branch.trim(), createBranch);
      setPath("");
      setBranch("");
      if (result.trustSaved) toast.success(t("Worktree created"));
      else
        toast.warning(
          t("Worktree created, but its trust could not be saved. Trust it when you open it."),
        );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      await load();
    }
  };

  return (
    <>
      <Dialog.Root open={open} onOpenChange={onOpenChange}>
        <Dialog.Portal>
          <DialogOverlay />
          <DialogSurface width="md">
            <DialogHeader
              icon={<FolderGit2 size={15} />}
              title={t("Worktrees")}
              description={t("Parallel checkouts for the same repository. Open one as a project.")}
              closeLabel={t("Close worktrees")}
            />

            <div className="min-h-0 flex-1 overflow-y-auto scroll-thin px-5 py-4">
              {!workspace ? (
                <p className="py-6 text-center text-label text-faint">
                  {t("Open a project first.")}
                </p>
              ) : loading && list.length === 0 ? (
                <div className="flex items-center gap-2 py-8 text-label text-faint">
                  <Loader2 size={13} className="animate-spin" />
                  {t("Reading worktrees…")}
                </div>
              ) : trust && !trust.gitRoot ? (
                <p className="py-6 text-center text-label text-faint">
                  {t("Not a git repository")}
                </p>
              ) : trust && !canRunGit ? (
                <div className="flex flex-col items-center gap-2 rounded-lg border border-border bg-surface-2/40 px-4 py-5 text-center">
                  <ShieldCheck size={15} className="text-faint" />
                  <p className="text-label font-medium">{t("Worktrees need project trust")}</p>
                  <p className="break-words text-label leading-4 text-faint">
                    {t(
                      "brandy runs Git in the repository at {root} only after you trust this project, because repository settings can run commands.",
                      { root: trust.gitRoot ?? "" },
                    )}
                  </p>
                  {trust.gitCommonDir ? (
                    <p className="break-words text-micro leading-4 text-faint">
                      {t("Its Git settings are in {commonDir}.", { commonDir: trust.gitCommonDir })}
                    </p>
                  ) : null}
                  {onRequestTrust ? (
                    <Button size="sm" variant="outline" className="mt-1" onClick={onRequestTrust}>
                      <ShieldCheck size={12} />
                      {t("Review trust")}
                    </Button>
                  ) : null}
                </div>
              ) : (
                <ul className="space-y-1">
                  {list.map((wt) => (
                    <li
                      key={wt.path}
                      className="flex items-start gap-2 rounded-lg border border-border bg-surface-2/40 px-3 py-2"
                    >
                      <GitBranch size={12} className="mt-0.5 shrink-0 text-faint" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-label font-medium">
                            {wt.branch || t(wt.detached ? "detached" : "worktree")}
                          </span>
                          {wt.locked ? (
                            <span className="text-micro text-warning">{t("locked")}</span>
                          ) : null}
                        </div>
                        <p className="mt-0.5 truncate font-mono text-micro text-faint">{wt.path}</p>
                      </div>
                      <Button size="xs" variant="outline" onClick={() => onOpen(wt.path)}>
                        {t("Open")}
                      </Button>
                      {list.length > 1 ? (
                        <Tooltip>
                          <TooltipTrigger
                            onClick={() => setRemove(wt)}
                            className="h-7 rounded-md px-1.5 text-micro text-faint hover:bg-danger/10 hover:text-danger"
                          >
                            {t("Remove")}
                          </TooltipTrigger>
                          <TooltipContent>{t("Remove worktree")}</TooltipContent>
                        </Tooltip>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}

              {workspace ? (
                <>
                  <h3 className="mt-5 text-label font-semibold uppercase tracking-label text-faint">
                    {t("New worktree")}
                  </h3>
                  <div className="mt-2 flex gap-2">
                    <TextInput
                      value={path}
                      onChange={(e) => setPath(e.target.value)}
                      disabled={!canRunGit}
                      placeholder={t("Absolute path")}
                      aria-label={t("Absolute path")}
                      className="min-w-0 flex-1 font-mono text-label"
                    />
                    <TextInput
                      value={branch}
                      onChange={(e) => setBranch(e.target.value)}
                      disabled={!canRunGit}
                      placeholder={createBranch ? t("new branch") : t("branch (optional)")}
                      aria-label={createBranch ? t("new branch") : t("branch (optional)")}
                      className="w-[180px] font-mono text-label"
                    />
                  </div>
                  <div className="mt-2 flex items-center gap-3">
                    <CheckboxField
                      checked={createBranch}
                      onCheckedChange={setCreateBranch}
                      className="flex items-center gap-1.5 text-micro text-subtle"
                      ariaLabel={t("Create branch")}
                    >
                      {t("Create branch")}
                    </CheckboxField>
                    <Button
                      size="xs"
                      variant="primary"
                      className="ml-auto"
                      disabled={!canRunGit || !path.trim() || (createBranch && !branch.trim())}
                      onClick={() => void add()}
                    >
                      {t("Create worktree")}
                    </Button>
                  </div>
                </>
              ) : null}
            </div>
          </DialogSurface>
        </Dialog.Portal>
      </Dialog.Root>
      <ConfirmDialog
        open={Boolean(remove)}
        onOpenChange={(next) => !next && setRemove(null)}
        title={t("Remove {branch}?", { branch: remove?.branch ?? "worktree" })}
        message={t(
          "The worktree directory is removed. Its branch and commits remain in the repository. Git refuses if the worktree has uncommitted files.",
        )}
        confirmLabel={t("Remove")}
        danger
        onConfirm={async () => {
          if (!workspace || !remove) return;
          try {
            await api.removeWorktree(workspace, remove.path, false);
            setRemove(null);
            await load();
          } catch (err) {
            setForceRemove({
              worktree: remove,
              error: err instanceof Error ? err.message : String(err),
            });
            setRemove(null);
          }
        }}
      />
      <ConfirmDialog
        open={Boolean(forceRemove)}
        onOpenChange={(next) => !next && setForceRemove(null)}
        title={t("Discard uncommitted changes?")}
        message={t(
          "Git refused to remove this worktree: {error}\n\nForcing the removal deletes uncommitted files. The branch and committed work remain.",
          { error: forceRemove?.error ?? "" },
        )}
        confirmLabel={t("Force remove")}
        danger
        onConfirm={async () => {
          if (!workspace || !forceRemove) return;
          try {
            await api.removeWorktree(workspace, forceRemove.worktree.path, true);
            setForceRemove(null);
            await load();
          } catch (err) {
            toast.error(err instanceof Error ? err.message : String(err));
          }
        }}
      />
    </>
  );
}
