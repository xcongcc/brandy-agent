import * as Dialog from "@/components/ui/dialog-compat";
import { Button } from "@/components/ui/button";
import { DialogHeader, DialogOverlay, DialogSurface } from "@/components/ui/dialog-shell";
import { Field, TextInput } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { Loader2, ScanSearch } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { t, type MessageKey } from "../lib/i18n";
import { REVIEW_TARGETS, type ReviewTarget } from "../lib/review";
import { reviewTargetText } from "./ReviewRows";

const TARGET_HINTS: Record<ReviewTarget, MessageKey> = {
  uncommitted: "Staged, unstaged, and untracked files, compared with HEAD.",
  staged: "What the next commit would record.",
  branch: "The commits on this branch since it left the base.",
};

/** The base a branch review starts with. */
const DEFAULT_BASE = "main";

/**
 * Chooses what pi reviews (ADR-044). Go reads the diff and starts the review
 * run; `onStart` rejects with the reason when it cannot, and the dialog
 * shows it. `busy` names why a review cannot start now.
 */
export function ReviewDialog({
  open,
  onOpenChange,
  busy,
  onStart,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  busy?: string | null;
  onStart: (target: ReviewTarget, base: string) => Promise<void>;
}) {
  const [target, setTarget] = useState<ReviewTarget>("uncommitted");
  const [base, setBase] = useState(DEFAULT_BASE);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const baseId = useId();
  const hintId = useId();
  const select = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setStarting(false);
  }, [open]);

  const ready = !busy && !starting && (target !== "branch" || base.trim() !== "");

  const submit = async () => {
    if (!ready) return;
    setStarting(true);
    setError(null);
    try {
      await onStart(target, target === "branch" ? base.trim() : "");
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <DialogOverlay />
        <DialogSurface
          width="sm"
          initialFocus={() => select.current?.querySelector<HTMLElement>("button") ?? true}
        >
          <DialogHeader
            title={t("Review changes")}
            description={t(
              "pi reviews the changes without editing anything and ends with a verdict that brandy checks against the diff.",
            )}
            closeLabel={t("Close review dialog")}
          />
          <form
            className="flex flex-col gap-3 px-5 py-4"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <div ref={select} className="flex flex-col gap-1.5">
              <span className="text-label font-medium text-subtle">{t("What to review")}</span>
              <Select
                value={target}
                options={REVIEW_TARGETS.map((value) => ({
                  value,
                  label: reviewTargetText(value),
                }))}
                onValueChange={(value) => setTarget(value as ReviewTarget)}
                ariaLabel={t("What to review")}
              />
              <p className="text-micro leading-4 text-faint">{t(TARGET_HINTS[target])}</p>
            </div>
            {target === "branch" ? (
              <Field label={t("Base branch or commit")} htmlFor={baseId}>
                <TextInput
                  id={baseId}
                  value={base}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={DEFAULT_BASE}
                  className="h-8 font-mono text-label"
                  onChange={(e) => setBase(e.target.value)}
                />
              </Field>
            ) : null}
            <p id={hintId} className="text-micro leading-4 text-faint">
              {t(
                "During the review pi can read files and run read-only commands, which still follow your approval mode. Edits and commands that change files are blocked without asking. A diff over 200 KB is cut short, and pi is told what was left out.",
              )}
            </p>
            {busy ? (
              <p className="text-micro leading-4 text-warning">{busy}</p>
            ) : error ? (
              <p role="alert" className="break-words text-micro leading-4 text-danger">
                {error}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button variant="outline" size="md" type="button">
                  {t("Cancel")}
                </Button>
              </Dialog.Close>
              <Button
                variant="primary"
                size="md"
                type="submit"
                disabled={!ready}
                aria-describedby={hintId}
              >
                {starting ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <ScanSearch size={13} />
                )}
                {t("Start review")}
              </Button>
            </div>
          </form>
        </DialogSurface>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
