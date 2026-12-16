import * as Dialog from "@/components/ui/dialog-compat";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { DialogHeader, DialogOverlay, DialogSurface } from "@/components/ui/dialog-shell";
import { Field, Textarea } from "@/components/ui/field";
import { useEffect, useId, useRef, useState } from "react";

import { composerField } from "../lib/focus-return";
import { t } from "../lib/i18n";
import type { Model } from "../lib/pi-types";
import {
  PLAN_CANDIDATE_STATUS,
  planCandidate,
  planReview,
  type PlanReview,
} from "../lib/plan-approval";
import { toast } from "../lib/toast";
import { DialogBoundary } from "./ErrorBoundary";
import { useChat } from "../store/chat";

type ModelRef = Pick<Model, "provider" | "id">;

/** The plan card's button that opens this dialog. */
export const PLAN_EDIT = "[data-plan-edit]";

const keyOf = (model: ModelRef) => `${model.provider}/${model.id}`;

/**
 * Plan review: before approving, the user can edit the plan, add notes for
 * the implementation, and pick the model that carries it out. The plan reply
 * in the session is never changed; the edited plan and the notes go with the
 * approval as a new message (ADR-009). The draft lives as long as this
 * component, which the app keys by the offered plan, so closing and opening
 * again keeps the edits. There is no approve shortcut; Enter in a field is a
 * new line.
 */
export function PlanReviewDialog({
  open,
  onOpenChange,
  plan,
  models,
  model,
  ready,
  onApprove,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The Markdown of the plan reply the bridge offers. */
  plan: string;
  /** The session's models, as the model picker lists them. */
  models: Model[];
  /** The session's current model. */
  model?: ModelRef;
  /** The plan is still offered and the session is idle. */
  ready: boolean;
  /** Resolves once the approval is delivered; rejects when it was not. */
  onApprove: (review: PlanReview & { model?: ModelRef }) => Promise<void>;
}) {
  const id = useId();
  const [edited, setEdited] = useState(plan);
  const [notes, setNotes] = useState("");
  // The model the user picked here; until then the list follows the
  // session's current model, which the model picker may change meanwhile.
  const [picked, setPicked] = useState<string | null>(null);
  const choice = picked ?? (model ? keyOf(model) : "");
  const [pending, setPending] = useState(false);
  // A second click or key press before the re-render must not approve again.
  const sending = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);

  const options: ComboboxOption[] = models.map((m) => ({
    value: keyOf(m),
    label: m.name || m.id,
    detail: m.provider,
  }));
  const selected = options.find((option) => option.value === choice) ?? null;
  const blank = edited.trim() === "";
  const canApprove = ready && !blank && !pending;

  const approve = () => {
    if (!canApprove || sending.current) return;
    sending.current = true;
    setPending(true);
    const target = models.find((m) => keyOf(m) === choice);
    const review = {
      ...planReview(plan, edited, notes),
      ...(target && (!model || keyOf(model) !== choice)
        ? { model: { provider: target.provider, id: target.id } }
        : {}),
    };
    onApprove(review)
      .then(() => onOpenChange(false))
      .catch((err) => toast.error(err instanceof Error ? err.message : String(err)))
      .finally(() => {
        sending.current = false;
        setPending(false);
      });
  };

  const hint = !ready
    ? t("The plan is not waiting for approval now. Your edits are kept.")
    : blank
      ? t("Enter a plan to approve it.")
      : t("The plan reply stays as pi wrote it; your edits and notes go with the approval.");

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        // A pending approval keeps the dialog until pi answers.
        if (!next && pending) return;
        onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <DialogOverlay />
        <DialogSurface
          width="xl"
          initialFocus={field}
          // Back to the card's Edit plan button, or to the composer once the
          // card has left (the plan was approved).
          finalFocus={() => document.querySelector<HTMLElement>(PLAN_EDIT) ?? composerField()}
        >
          <DialogHeader
            title={t("Review the plan")}
            description={t(
              "Edit the plan, add notes, and choose the model before pi starts. Plan mode stays on until you approve.",
            )}
            closeLabel={t("Close plan review")}
          />
          <div className="min-h-0 flex-1 overflow-y-auto scroll-thin px-5 py-4">
            <Field label={t("Plan")} htmlFor={`${id}-plan`}>
              <Textarea
                id={`${id}-plan`}
                ref={field}
                rows={14}
                value={edited}
                readOnly={pending}
                aria-invalid={blank || undefined}
                className="max-h-96 resize-y font-mono text-label"
                onChange={(e) => setEdited(e.target.value)}
              />
            </Field>
            <Field
              label={t("Notes for the implementation")}
              htmlFor={`${id}-notes`}
              className="mt-3"
            >
              <Textarea
                id={`${id}-notes`}
                rows={3}
                value={notes}
                readOnly={pending}
                placeholder={t("For example: keep the public API, add tests first")}
                className="resize-y"
                onChange={(e) => setNotes(e.target.value)}
              />
            </Field>
            <div className="mt-3 flex flex-col gap-1.5">
              <span id={`${id}-model`} className="text-label font-medium text-subtle">
                {t("Model for the implementation")}
              </span>
              {options.length > 0 ? (
                <Combobox
                  value={selected}
                  options={options}
                  onValueChange={(option) => setPicked(option.value)}
                  ariaLabel={t("Model for the implementation")}
                  placeholder={t("Search models…")}
                  emptyLabel={t("No models match your search.")}
                  disabled={pending}
                />
              ) : (
                <p className="text-label text-faint">
                  {t("No models are available. The current model carries out the plan.")}
                </p>
              )}
              <p className="text-micro leading-4 text-faint">
                {t(
                  "Another model is switched for this chat before the approval and becomes the default model for new chats, as in the model picker.",
                )}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border px-5 py-3">
            <p id={`${id}-hint`} className="min-w-0 text-micro leading-4 text-faint">
              {hint}
            </p>
            <div className="flex shrink-0 gap-2">
              <Dialog.Close asChild>
                <Button variant="outline" size="md" disabled={pending}>
                  {t("Cancel")}
                </Button>
              </Dialog.Close>
              <Button
                variant="primary"
                size="md"
                disabled={!canApprove}
                aria-describedby={`${id}-hint`}
                onClick={approve}
              >
                {pending ? t("Starting…") : t("Approve and start")}
              </Button>
            </div>
          </div>
        </DialogSurface>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The plan a review was opened for, with its draft's open state. */
export type PlanReviewTarget = {
  /** The chat's session key. */
  key: string;
  /** The plan reply's entry id. */
  entryId: string;
  /** The plan's text when the review opened. */
  plan: string;
  open: boolean;
};

const idOf = (target: Pick<PlanReviewTarget, "key" | "entryId">) =>
  `${target.key}:${target.entryId}`;

/**
 * Opens the review of a plan: its draft if one exists, else a new one. Every
 * other draft is closed but kept, so each chat keeps its own while its plan
 * is offered.
 */
export function openPlanReview(
  drafts: readonly PlanReviewTarget[],
  target: Omit<PlanReviewTarget, "open">,
): PlanReviewTarget[] {
  const id = idOf(target);
  const kept = drafts.map((d) => ({ ...d, open: idOf(d) === id }));
  return kept.some((d) => idOf(d) === id) ? kept : [...kept, { ...target, open: true }];
}

/** Closes or reopens one draft. */
export function setPlanReviewOpen(
  drafts: readonly PlanReviewTarget[],
  target: Pick<PlanReviewTarget, "key" | "entryId">,
  open: boolean,
): PlanReviewTarget[] {
  return drafts.map((d) => (idOf(d) === idOf(target) ? { ...d, open } : d));
}

/** Removes the draft of a plan that is no longer offered. */
export function dropPlanReview(
  drafts: readonly PlanReviewTarget[],
  target: Pick<PlanReviewTarget, "key" | "entryId">,
): PlanReviewTarget[] {
  return drafts.filter((d) => idOf(d) !== idOf(target));
}

/**
 * Every plan review draft, one per chat and plan, each mounted so it keeps
 * its edits while closed. `onGone` drops a draft whose plan is no longer
 * offered.
 */
export function PlanReviewDialogs({
  drafts,
  onOpenChange,
  onGone,
}: {
  drafts: readonly PlanReviewTarget[];
  onOpenChange: (target: PlanReviewTarget, open: boolean) => void;
  onGone: (target: PlanReviewTarget) => void;
}) {
  return drafts.map((target) => (
    <DialogBoundary
      key={idOf(target)}
      region="plan-review"
      open={target.open}
      onOpenChange={(open) => onOpenChange(target, open)}
    >
      <SessionPlanReviewDialog
        target={target}
        onOpenChange={(open) => onOpenChange(target, open)}
        onGone={() => onGone(target)}
      />
    </DialogBoundary>
  ));
}

/**
 * Plan review for one chat: the chat it was opened from, not whichever is
 * active later, since the native menu can switch chats while it is open.
 * `onGone` runs when the bridge no longer offers that plan: it was approved,
 * a run started, or the chat closed.
 */
export function SessionPlanReviewDialog({
  target,
  onOpenChange,
  onGone,
}: {
  target: PlanReviewTarget;
  onOpenChange: (open: boolean) => void;
  onGone: () => void;
}) {
  const session = useChat((s) => s.sessions[target.key]);
  const offered = session?.appId ? session.statuses[PLAN_CANDIDATE_STATUS] : undefined;
  const gone = offered !== target.entryId;

  useEffect(() => {
    if (gone) onGone();
  }, [gone, onGone]);

  return (
    <PlanReviewDialog
      open={target.open && !gone}
      onOpenChange={onOpenChange}
      plan={target.plan}
      models={session?.models ?? []}
      model={session?.model ?? undefined}
      ready={planCandidate(session) === target.entryId}
      onApprove={(review) => useChat.getState().approvePlan(target.key, target.entryId, review)}
    />
  );
}
