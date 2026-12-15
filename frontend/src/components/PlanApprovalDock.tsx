import { Target } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";

import { returnFocusFromDock, useFocusLeave } from "../lib/focus-return";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";

type Props = {
  /** Sends the approval; resolves once the request is delivered. */
  onApprove: () => Promise<void>;
  /**
   * Opens plan review, where the user edits the plan, adds notes, and picks
   * the model before approving. Absent while the plan's text is not loaded.
   */
  onReview?: () => void;
  /** Moves focus to the composer, where the user types feedback. */
  onKeepPlanning: () => void;
  onExit: () => void;
};

/**
 * The card above the composer that offers the finished plan for approval. It
 * shares the slot of the dialog dock and is shown only while no dialog waits.
 * Approving turns plan mode off and starts the plan's run in this session;
 * Edit plan… opens plan review (`PlanReviewDialog`) to approve with changes.
 * `SessionAnnouncer` announces it. The card does not take focus when it
 * appears; when it leaves while it holds focus (approved or exited), focus goes
 * to the composer. A failed approval keeps the card and focus.
 */
export function PlanApprovalDock({ onApprove, onReview, onKeepPlanning, onExit }: Props) {
  const [pending, setPending] = useState(false);
  const titleId = useId();
  const root = useFocusLeave<HTMLDivElement>(returnFocusFromDock);

  // A second click before the re-render must not approve again.
  const sending = useRef(false);

  const approve = () => {
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    onApprove()
      .catch((err) => toast.error(err instanceof Error ? err.message : String(err)))
      .finally(() => {
        sending.current = false;
        setPending(false);
      });
  };

  return (
    <div ref={root} className="mx-auto w-full max-w-chat px-5 pb-2">
      <section
        aria-labelledby={titleId}
        data-plan-approval
        className="overflow-hidden rounded-xl border border-brand/30 bg-surface shadow-float"
      >
        <div className="flex items-start gap-2.5 border-b border-border/70 bg-brand-soft/40 px-3.5 py-2.5">
          <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border border-brand/30 bg-surface text-brand-ink">
            <Target aria-hidden="true" size={11} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-label font-medium text-brand-ink">
              {t("Plan ready")}
            </h2>
            <p className="mt-1 text-label leading-5 text-subtle">
              {t(
                "Approve to turn off plan mode and start. To change the plan, type your feedback below.",
              )}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 px-3.5 py-2.5">
          <Button variant="primary" size="md" disabled={pending} onClick={approve}>
            {pending ? t("Starting…") : t("Approve and start")}
          </Button>
          {onReview ? (
            <Button
              variant="secondary"
              size="md"
              disabled={pending}
              data-plan-edit
              onClick={onReview}
            >
              {t("Edit plan…")}
            </Button>
          ) : null}
          <Button variant="ghost" size="md" disabled={pending} onClick={onKeepPlanning}>
            {t("Keep planning")}
          </Button>
          <Button variant="outline" size="md" disabled={pending} onClick={onExit}>
            {t("Exit plan mode")}
          </Button>
        </div>
      </section>
    </div>
  );
}
