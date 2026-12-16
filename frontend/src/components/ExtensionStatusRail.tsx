import { useId, useState } from "react";

import { cn } from "../lib/cn";
import { t } from "../lib/i18n";
import { COMPACTION_STATUS } from "../lib/compaction-notices";
import { SLIM_STATUS } from "../lib/context-slim";
import { PLAN_CANDIDATE_STATUS, PLAN_STATUS } from "../lib/plan-approval";
import { REVIEW_STATUS } from "../lib/review";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

const ANSI =
  /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

/** Statuses that brandy shows in its own controls instead of the rail. */
const OWN_STATUSES = new Set([
  "brandy-agent:guard",
  PLAN_STATUS,
  PLAN_CANDIDATE_STATUS,
  COMPACTION_STATUS,
  SLIM_STATUS,
  REVIEW_STATUS,
]);

function clean(text: string): string {
  return text.replace(ANSI, "").replace(/\s+/g, " ").trim();
}

export function ExtensionStatusRail({
  statuses,
  widgets,
  showWidgets,
}: {
  statuses: Record<string, string>;
  widgets: Record<string, string[]>;
  showWidgets?: boolean;
}) {
  const [openWidgets, setOpenWidgets] = useState(false);
  const panelId = useId();
  const items = Object.entries(statuses)
    .filter(([key]) => !OWN_STATUSES.has(key))
    .map(([key, value]) => ({ key, value: clean(value) }))
    .filter((item) => item.value.length > 0)
    .slice(0, 6);
  const widgetKeys = Object.keys(widgets);
  if (items.length === 0 && (!showWidgets || widgetKeys.length === 0)) return null;

  return (
    <div className="mx-auto w-full max-w-chat px-5 pb-1">
      <div className="flex flex-wrap items-center gap-1.5">
        {items.length > 0 ? (
          // Tailwind's list-style: none drops the list role in WebKit, so it is restated.
          <ul
            role="list"
            aria-label={t("Extension status")}
            className="flex min-w-0 flex-wrap items-center gap-1.5"
          >
            {items.map((item) => (
              <li key={item.key} className="flex min-w-0">
                <Tooltip>
                  <TooltipTrigger
                    data-extension-status={item.key}
                    className="inline-flex min-w-0 max-w-[260px] rounded-full border border-border bg-surface/70 px-2 py-0.5 text-micro text-faint"
                  >
                    <span className="sr-only">{item.key}: </span>
                    <span className="min-w-0 truncate">{item.value}</span>
                  </TooltipTrigger>
                  <TooltipContent>
                    <span className="block font-medium font-mono">{item.key}</span>
                    <span className="block break-words">{item.value}</span>
                  </TooltipContent>
                </Tooltip>
              </li>
            ))}
          </ul>
        ) : null}
        {showWidgets && widgetKeys.length > 0 ? (
          <button
            type="button"
            aria-expanded={openWidgets}
            aria-controls={openWidgets ? panelId : undefined}
            onClick={() => setOpenWidgets((v) => !v)}
            className={cn(
              "rounded-full border px-2 py-0.5 text-micro transition-colors",
              openWidgets
                ? "border-border-strong bg-surface-3 text-fg"
                : "border-border bg-surface/70 text-faint hover:text-subtle",
            )}
          >
            {widgetKeys.length === 1
              ? t("1 widget")
              : t("{count} widgets", { count: widgetKeys.length })}
          </button>
        ) : null}
      </div>
      {showWidgets && openWidgets ? (
        <div
          id={panelId}
          className="mt-1.5 max-h-[180px] overflow-y-auto scroll-thin rounded-lg border border-border bg-surface p-2"
        >
          {Object.entries(widgets).map(([key, lines]) => (
            <div key={key} className="mb-1 last:mb-0">
              <div className="text-micro uppercase tracking-label text-faint">{key}</div>
              <pre className="whitespace-pre-wrap font-mono code-text-dense leading-4 text-subtle">
                {lines.map(clean).join("\n")}
              </pre>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
