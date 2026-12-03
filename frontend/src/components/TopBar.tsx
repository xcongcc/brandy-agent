import { ChevronRight, PanelLeft, PanelRight, Search } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../lib/cn";
import { t, type MessageKey } from "../lib/i18n";
import { pathName } from "../lib/paths";
import { shortcuts } from "../app/shortcuts";
import { formatShortcut } from "../lib/platform";
import type { RunState, Workspace } from "../lib/types";
import { useWidthStage } from "../lib/use-width-stage";
import { Kbd } from "./ui/kbd";
import { StatusPill, type PillTone } from "./ui/status-pill";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

const stateLabel: Record<RunState, MessageKey> = {
  idle: "Ready",
  working: "Working",
  "needs-input": "Needs input",
  error: "Error",
  sleeping: "Sleeping",
};

const stateTone: Record<RunState, PillTone> = {
  idle: "ready",
  working: "brand",
  "needs-input": "warning",
  error: "danger",
  sleeping: "faint",
};

/**
 * Header widths, in CSS px, below which the right group collapses a stage.
 * The interface size zooms the page, and both viewport media queries and
 * WebKit container queries ignore that zoom (P-076), so the stage follows the
 * header's own `clientWidth`, which is zoomed CSS px in Chrome and WebKit.
 *
 * Each threshold is the widest bar the previous stage needs with an empty
 * title, plus 120 px for the title. The widest case is WebKit at UI 11, where
 * rem lengths are not zoomed, with the Windows `Ctrl+K` hint: 686 px with
 * everything shown and 538 px without the companion name (English, "Needs
 * input", a companion, no Preview pill). Chrome needs 575 and 460. The fully
 * collapsed bar needs at most 361 px; the desktop header is at least 611 px
 * (a 960 px window at UI 22, where the sidebar overlays). The measured
 * numbers are in the top bar notes in docs-dev/ux.md.
 */
export const TOPBAR_STAGE1_BELOW = 806;
export const TOPBAR_STAGE2_BELOW = 658;

export type TopBarStage = 0 | 1 | 2;

/** 0: everything shows. 1: the companion name hides. 2: the Commands label, shortcut, and Preview hide and spacing tightens. */
export function topBarStage(width: number): TopBarStage {
  if (width >= TOPBAR_STAGE1_BELOW) return 0;
  if (width >= TOPBAR_STAGE2_BELOW) return 1;
  return 2;
}

const iconButton =
  "flex size-7 shrink-0 items-center justify-center rounded-md text-subtle transition-colors hover:bg-surface-2 hover:text-fg";

export function TopBar({
  workspace,
  title,
  state,
  rightOpen,
  sidebarOpen,
  uiFontSize,
  preview,
  sessionActions,
  onPalette,
  onToggleRight,
  onToggleSidebar,
}: {
  workspace: Workspace | null;
  title: string;
  state: RunState;
  rightOpen: boolean;
  sidebarOpen: boolean;
  /** Re-measures the header when the interface size changes. */
  uiFontSize?: number;
  preview?: boolean;
  sessionActions?: ReactNode;
  onPalette: () => void;
  onToggleRight: () => void;
  onToggleSidebar: () => void;
}) {
  // The header's width comes from its parent, not from the stage, so the
  // stage change cannot feed back into the observed size.
  const [header, stage] = useWidthStage<HTMLElement, TopBarStage>(topBarStage, 0, uiFontSize);

  const tight = stage === 2;

  return (
    <header
      ref={header}
      data-topbar-stage={stage}
      className={cn(
        "group/topbar drag flex h-[52px] shrink-0 items-center border-b border-border/70 pl-4",
        tight ? "gap-2 pr-3" : "gap-3 pr-4",
        !sidebarOpen && "pl-[calc(var(--mygo-titlebar-inset-left,0px)+16px)]",
      )}
    >
      <Tooltip>
        <TooltipTrigger
          onClick={onToggleSidebar}
          data-panel-toggle="sidebar"
          aria-label={t("Toggle sidebar")}
          aria-expanded={sidebarOpen}
          className={iconButton}
        >
          <PanelLeft size={15} />
        </TooltipTrigger>
        <TooltipContent side="bottom">{t("Toggle sidebar")}</TooltipContent>
      </Tooltip>
      <div data-slot="topbar-title" className="flex min-w-0 flex-1 items-center gap-1.5 text-label">
        <span className="truncate text-subtle">
          {workspace ? pathName(workspace.path) : t("No project")}
        </span>
        <ChevronRight size={12} className="shrink-0 text-faint" />
        <span className="truncate font-medium text-fg">{title}</span>
      </div>

      <div
        data-slot="topbar-actions"
        className={cn(
          "no-drag ml-auto flex shrink-0 items-center whitespace-nowrap",
          tight ? "gap-1" : "gap-1.5",
        )}
      >
        {preview && !tight ? (
          <StatusPill tone="neutral" dot={false} className="mr-1">
            {t("Preview")}
          </StatusPill>
        ) : null}
        <StatusPill tone={stateTone[state]} className={tight ? undefined : "mr-1"}>
          {t(stateLabel[state])}
        </StatusPill>

        {sessionActions}
        <Tooltip>
          <TooltipTrigger
            onClick={onPalette}
            className="flex h-7 shrink-0 items-center gap-2 whitespace-nowrap rounded-md border border-border bg-surface px-2 text-label text-subtle transition-colors hover:border-border-strong hover:text-fg"
          >
            <Search size={12} aria-hidden />
            <span className={tight ? "sr-only" : "whitespace-nowrap"}>{t("Commands")}</span>
            {tight ? null : (
              <Kbd className="ml-0.5">{formatShortcut(shortcuts.commandPalette)}</Kbd>
            )}
          </TooltipTrigger>
          <TooltipContent side="bottom" className="flex items-center gap-1.5">
            {t("Command palette")}
            <Kbd>{formatShortcut(shortcuts.commandPalette)}</Kbd>
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger
            onClick={onToggleRight}
            data-panel-toggle="changes"
            aria-label={t("Toggle changes panel")}
            className={cn(
              "flex size-7 shrink-0 items-center justify-center rounded-md border transition-colors",
              rightOpen
                ? "border-border-strong bg-surface-3 text-fg"
                : "border-transparent text-subtle hover:bg-surface-2 hover:text-fg",
            )}
          >
            <PanelRight size={14} />
          </TooltipTrigger>
          <TooltipContent side="bottom">{t("Toggle changes panel")}</TooltipContent>
        </Tooltip>
      </div>
    </header>
  );
}
