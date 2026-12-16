import * as Dialog from "@/components/ui/dialog-compat";
import { DialogHeader, DialogOverlay, DialogSurface } from "@/components/ui/dialog-shell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SectionLabel } from "@/components/ui/section-label";
import { Clipboard, FolderOpen, Loader2, Minus, Plus, Undo2 } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";

import { api } from "../lib/api";
import { hunkLabel, hunkRange, wholeReason } from "../lib/git-changes";
import type { FileHunks, HunkSide } from "../mygo";
import { ConfirmDialog } from "./ConfirmDialog";
import { DiffView } from "./DiffView";
import { revealFile } from "../lib/reveal";

type Side = "unstaged" | "staged";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * One changed file: its unstaged and staged hunks, each with a checkbox, and
 * the actions that move the chosen hunks (ADR-042). Hunks are named by the ids
 * Go computed from the current diff; after every action, or a refusal because
 * the file changed, the hunks are read again and the choice is cleared.
 */
export function DiffDialog({
  open,
  onOpenChange,
  workspace,
  root,
  path,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace: string;
  /** Repository top level; `path` is relative to it, as Git status reports. */
  root: string;
  path: string;
  /** Called after the index or working tree changed, so the list is read again. */
  onChanged?: () => void;
}) {
  const [diff, setDiff] = useState("");
  const [hunks, setHunks] = useState<FileHunks | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Record<Side, Set<string>>>({
    unstaged: new Set(),
    staged: new Set(),
  });
  const [busy, setBusy] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const generation = useRef(0);

  const load = useCallback(async () => {
    const mine = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const [d, h] = await Promise.all([
        api.gitDiff(workspace, path),
        api.gitHunks(workspace, path),
      ]);
      if (mine !== generation.current) return;
      setDiff(d);
      setHunks(h);
    } catch (err) {
      if (mine === generation.current) setError(errorText(err));
    } finally {
      if (mine === generation.current) {
        setLoading(false);
        setChosen({ unstaged: new Set(), staged: new Set() });
      }
    }
  }, [workspace, path]);

  useEffect(() => {
    if (!open || !path) return;
    setDiff("");
    setHunks(null);
    void load();
    return () => {
      generation.current++;
    };
  }, [open, path, load]);

  // Every action clears the choice, which disables the button that started
  // it, and can remove the hunk rows; focus moves to the dialog body first so
  // it never falls to the page.
  const act = async (op: () => Promise<void>, done: string) => {
    body.current?.focus();
    setBusy(true);
    try {
      await op();
      toast.success(done);
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      await load();
      setBusy(false);
      onChanged?.();
    }
  };

  const ids = (side: Side) => [...chosen[side]];
  const stage = () =>
    act(() => api.gitStageHunks(workspace, path, ids("unstaged")), t("Hunks staged"));
  const unstage = () =>
    act(() => api.gitUnstageHunks(workspace, path, ids("staged")), t("Hunks unstaged"));
  const discard = async () => {
    setConfirmDiscard(false);
    await act(() => api.gitDiscardHunks(workspace, path, ids("unstaged")), t("Hunks discarded"));
  };
  const stageFile = () => act(() => api.gitStageFile(workspace, path), t("File staged"));
  const unstageFile = () => act(() => api.gitUnstageFile(workspace, path), t("File unstaged"));

  const toggle = (side: Side, id: string, on: boolean) =>
    setChosen((cur) => {
      const next = new Set(cur[side]);
      if (on) next.add(id);
      else next.delete(id);
      return { ...cur, [side]: next };
    });
  const toggleAll = (side: Side, all: string[], on: boolean) =>
    setChosen((cur) => ({ ...cur, [side]: on ? new Set(all) : new Set() }));

  const fullPath = `${root.replace(/\/$/, "")}/${path}`;
  const empty =
    hunks !== null &&
    hunks.unstaged.hunks.length === 0 &&
    !hunks.unstaged.whole &&
    hunks.staged.hunks.length === 0 &&
    !hunks.staged.whole;
  const discardCount = chosen.unstaged.size;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <DialogOverlay />
        <DialogSurface width="xl">
          <DialogHeader
            title={<span className="truncate font-mono">{path}</span>}
            description={t("Choose hunks to stage, unstage, or discard.")}
            closeLabel={t("Close diff")}
            actions={
              <>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={!diff.trim()}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(diff);
                      toast.success(t("Patch copied"));
                    } catch {
                      toast.error(t("Could not copy the patch"));
                    }
                  }}
                >
                  <Clipboard size={11} />
                  {t("Copy patch")}
                </Button>
                <Button variant="outline" size="xs" onClick={() => revealFile(fullPath, path)}>
                  <FolderOpen size={11} />
                  {t("Reveal")}
                </Button>
              </>
            }
          />
          <div
            ref={body}
            tabIndex={-1}
            aria-busy={busy || loading}
            className="min-h-0 flex-1 space-y-4 overflow-auto scroll-thin p-3 focus-visible:-outline-offset-2"
          >
            {loading && !hunks ? (
              <div className="flex items-center justify-center gap-2 py-16 text-label text-faint">
                <Loader2 size={14} className="animate-spin" />
                {t("Reading diff…")}
              </div>
            ) : error ? (
              <div className="px-3 py-12 text-center text-label text-danger">{error}</div>
            ) : !hunks || empty ? (
              <div className="px-3 py-12 text-center text-label text-faint">
                {t("No textual diff for this file.")}
              </div>
            ) : (
              <>
                <HunkSection
                  name="unstaged"
                  side={hunks.unstaged}
                  chosen={chosen.unstaged}
                  busy={busy}
                  onToggle={(id, on) => toggle("unstaged", id, on)}
                  onToggleAll={(all, on) => toggleAll("unstaged", all, on)}
                  actions={
                    <>
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={busy || chosen.unstaged.size === 0}
                        onClick={() => void stage()}
                      >
                        <Plus size={11} />
                        {t("Stage selected")}
                      </Button>
                      <Button
                        variant="destructive"
                        size="xs"
                        disabled={busy || chosen.unstaged.size === 0}
                        onClick={() => setConfirmDiscard(true)}
                      >
                        <Undo2 size={11} />
                        {t("Discard selected")}
                      </Button>
                    </>
                  }
                  wholeAction={
                    hunks.unstaged.whole !== "conflict" ? (
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={busy}
                        onClick={() => void stageFile()}
                      >
                        <Plus size={11} />
                        {t("Stage file")}
                      </Button>
                    ) : null
                  }
                />
                <HunkSection
                  name="staged"
                  side={hunks.staged}
                  chosen={chosen.staged}
                  busy={busy}
                  onToggle={(id, on) => toggle("staged", id, on)}
                  onToggleAll={(all, on) => toggleAll("staged", all, on)}
                  actions={
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={busy || chosen.staged.size === 0}
                      onClick={() => void unstage()}
                    >
                      <Minus size={11} />
                      {t("Unstage selected")}
                    </Button>
                  }
                  wholeAction={
                    hunks.staged.whole !== "conflict" ? (
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={busy}
                        onClick={() => void unstageFile()}
                      >
                        <Minus size={11} />
                        {t("Unstage file")}
                      </Button>
                    ) : null
                  }
                />
              </>
            )}
          </div>
          <ConfirmDialog
            open={confirmDiscard}
            onOpenChange={setConfirmDiscard}
            title={
              discardCount === 1
                ? t("Discard 1 hunk?")
                : t("Discard {count} hunks?", { count: discardCount })
            }
            message={t(
              "This removes the selected changes from {path} in the working tree. Staged changes are kept. This cannot be undone by brandy.",
              { path },
            )}
            confirmLabel={t("Discard hunks")}
            danger
            busy={busy}
            finalFocus={body}
            onConfirm={discard}
          />
        </DialogSurface>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function HunkSection({
  name,
  side,
  chosen,
  busy,
  onToggle,
  onToggleAll,
  actions,
  wholeAction,
}: {
  name: Side;
  side: HunkSide;
  chosen: Set<string>;
  busy: boolean;
  onToggle: (id: string, on: boolean) => void;
  onToggleAll: (all: string[], on: boolean) => void;
  actions: React.ReactNode;
  wholeAction: React.ReactNode;
}) {
  const headingId = useId();
  if (side.hunks.length === 0 && !side.whole) return null;
  const title = name === "staged" ? t("Staged") : t("Unstaged");
  const all = side.hunks.map((h) => h.id);
  const some = chosen.size > 0;
  const every = some && chosen.size === all.length;
  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <div className="flex min-h-6 items-center gap-2">
        {side.whole ? null : (
          <Checkbox
            target
            checked={every}
            indeterminate={some && !every}
            disabled={busy}
            onCheckedChange={(on) => onToggleAll(all, on)}
            ariaLabel={
              name === "staged" ? t("Select all staged hunks") : t("Select all unstaged hunks")
            }
          />
        )}
        <SectionLabel>
          <h3 id={headingId}>{title}</h3>
        </SectionLabel>
        <div className="ml-auto flex items-center gap-1.5">
          {side.whole ? wholeAction : actions}
        </div>
      </div>
      {side.whole ? (
        <>
          <p className="text-label leading-5 text-subtle">{wholeReason(side.whole)}</p>
          {side.patch ? <DiffView diff={side.patch} /> : null}
        </>
      ) : (
        <>
          {side.modeChange ? (
            <p className="text-micro leading-4 text-faint">
              {t("The file mode also changed. Stage the whole file to include it.")}
            </p>
          ) : null}
          <ul className="space-y-2">
            {side.hunks.map((hunk) => {
              const label = hunkLabel(hunk.header);
              return (
                <li key={hunk.id} className="space-y-1">
                  <div className="flex items-center gap-2 text-micro text-faint">
                    <Checkbox
                      target
                      checked={chosen.has(hunk.id)}
                      disabled={busy}
                      onCheckedChange={(on) => onToggle(hunk.id, on)}
                      ariaLabel={
                        name === "staged"
                          ? t("Staged hunk, {lines}", { lines: label })
                          : t("Unstaged hunk, {lines}", { lines: label })
                      }
                    />
                    <span className="font-mono text-brand-ink">{label}</span>
                    <span className="min-w-0 truncate font-mono">
                      {hunkRange(hunk.header)?.context}
                    </span>
                    <span className="ml-auto shrink-0 tabular-nums">
                      <span className="text-success">+{hunk.additions}</span>{" "}
                      <span className="text-danger">−{hunk.deletions}</span>
                    </span>
                  </div>
                  <DiffView lines={hunk.lines} />
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
