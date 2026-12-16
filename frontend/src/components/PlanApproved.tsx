import { Check } from "lucide-react";

import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import { t } from "../lib/i18n";
import type { ChatItem } from "../lib/transcript";

/**
 * The separator for an approved plan. When the user changed it in plan
 * review, the notes follow, and the edited plan opens from a folded line;
 * the plan reply above keeps the text pi wrote.
 */
export function PlanApproved({ item }: { item: Extract<ChatItem, { kind: "plan-approved" }> }) {
  const marker = (
    <Marker variant="separator" className="my-5">
      <MarkerIcon className="text-success">
        <Check size={13} />
      </MarkerIcon>
      <MarkerContent data-find-text className="text-label leading-5">
        {t("Plan approved. Starting.")}
      </MarkerContent>
    </Marker>
  );
  if (!item.notes && !item.plan) return marker;
  return (
    <div className="mb-5" data-plan-review>
      {marker}
      <div className="-mt-2 flex flex-col gap-2 rounded-lg border border-border bg-surface-2/40 px-3 py-2">
        {item.notes ? (
          <div className="flex flex-col gap-0.5">
            <span className="text-micro font-medium text-faint">
              {t("Notes for the implementation")}
            </span>
            <p data-find-text className="text-label leading-5 whitespace-pre-wrap text-fg">
              {item.notes}
            </p>
          </div>
        ) : null}
        {item.plan ? (
          <Trace>
            <TraceCollapsible>
              <TraceCollapsibleTrigger className="text-faint hover:text-subtle [&_svg]:size-3">
                <TraceLine className="text-micro text-faint">
                  <TraceTitle>{t("Edited plan")}</TraceTitle>
                </TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent className="pt-1 text-label leading-5">
                <p className="whitespace-pre-wrap text-fg">{item.plan}</p>
              </TraceCollapsibleContent>
            </TraceCollapsible>
          </Trace>
        ) : null}
      </div>
    </div>
  );
}
