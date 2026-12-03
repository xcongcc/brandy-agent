import { Target } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";

import { t } from "../lib/i18n";
import { toast } from "../lib/toast";

type Props = {
  /** Sends the approval; resolves once the request is delivered. */
  onApprove: () => Promise<void>;
  /** Moves focus to the composer, where the user types feedback. */
  onKeepPlanning: () => void;
  onExit: () => void;
};

/**
 * The card above the composer that offers the finished plan for approval. It
 * shares the slot of the dialog dock and is shown only while no dialog waits.
 * Approving turns plan mode off and starts the plan's run in this session.
 * `PlanAnnouncer` announces it.
 */
export function PlanApprovalDock({ onApprove, onKeepPlanning, onExit }: Props) {
  const [pending, setPending] = useState(false);
  const titleId = useId();

  const approve = () => {
    if (pending) return;
    setPending(true);
    onApprove()
      .catch((err) => toast.error(err instanceof Error ? err.message : String(err)))
      .finally(() => setPending(false));
  };

  return (
    <div className="mx-auto w-full max-w-chat px-5 pb-2">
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

/**
 * A status region that stays mounted in the dock slot, so screen readers
 * already watch it when a plan is offered; the text goes in when the card
 * appears and is cleared when it goes.
 */
export function PlanAnnouncer({ candidate }: { candidate: string | null }) {
  return (
    <span role="status" className="sr-only" data-plan-announcer>
      {candidate ? t("Plan ready") : ""}
    </span>
  );
}
