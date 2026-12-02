import { ArrowUpRight, Bug, FileSearch, GitPullRequest, type LucideIcon } from "lucide-react";

import { cn } from "../lib/cn";
import { t, type MessageKey } from "../lib/i18n";
import { pathName } from "../lib/paths";
import type { Workspace } from "../lib/types";
import { useWidthStage } from "../lib/use-width-stage";
import { BrandMark } from "./BrandMark";

const starters: { icon: LucideIcon; label: MessageKey; prompt: MessageKey }[] = [
  {
    icon: FileSearch,
    label: "Explain this codebase",
    prompt:
      "Give me a tour of this codebase: the main entry points, the data flow, and where I should start reading.",
  },
  {
    icon: Bug,
    label: "Find and fix a bug",
    prompt: "Look for a real bug in this project, explain the root cause, and fix it with a test.",
  },
  {
    icon: GitPullRequest,
    label: "Review my changes",
    prompt: "Review the current uncommitted changes for correctness, risks, and missing tests.",
  },
];

/**
 * Starter grid width, in CSS px, from which the cards sit in three columns:
 * the grid's `clientWidth` in a 1101 px window at UI 14 with both panels
 * docked. Below it
 * the cards stack.
 */
export const STARTER_GRID_COLUMNS_AT = 397;

function starterColumns(width: number): 1 | 3 {
  return width >= STARTER_GRID_COLUMNS_AT ? 3 : 1;
}

export function EmptyState({
  workspace,
  onStarter,
  uiFontSize,
}: {
  workspace: Workspace | null;
  onStarter: (prompt: string) => void;
  /** Re-measures the starter grid when the interface size changes. */
  uiFontSize?: number;
}) {
  // The grid's width comes from the page, not from its columns.
  const [gridRef, columns] = useWidthStage<HTMLDivElement, 1 | 3>(starterColumns, 3, uiFontSize);
  return (
    <div className="mx-auto flex min-h-full w-full max-w-empty flex-col justify-center px-8 pb-10 pt-16">
      <div className="mb-5 flex items-center gap-3">
        <BrandMark size={38} />
        <div
          className={cn(
            "text-label font-medium tracking-label text-faint",
            workspace && "uppercase",
          )}
        >
          {workspace ? pathName(workspace.path) : "brandy"}
        </div>
      </div>
      <h1 className="max-w-[560px] text-balance text-display font-semibold tracking-tight">
        {t("What are we building?")}
      </h1>
      <p className="mt-3 max-w-[520px] text-body leading-6 text-subtle">
        {t(
          "Pi works in your project folder with your models, skills, and extensions. Describe the outcome; it will inspect, edit, and run commands.",
        )}
      </p>

      <div
        ref={gridRef}
        className={cn("mt-8 grid max-w-[620px] gap-2", columns === 3 && "grid-cols-3")}
      >
        {starters.map(({ icon: Icon, label, prompt }) => (
          <button
            key={label}
            type="button"
            onClick={() => onStarter(t(prompt))}
            className="group flex flex-col items-start gap-3 rounded-xl border border-border/80 bg-surface/70 p-3.5 text-left transition-colors hover:border-border-strong hover:bg-surface"
          >
            <span className="flex size-7 items-center justify-center rounded-lg bg-surface-2 text-subtle transition-colors group-hover:text-brand-ink">
              <Icon size={14} />
            </span>
            <span className="flex w-full items-start justify-between gap-2">
              <span className="text-label font-medium leading-4">{t(label)}</span>
              <ArrowUpRight size={12} className="mt-0.5 shrink-0 text-faint" />
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
