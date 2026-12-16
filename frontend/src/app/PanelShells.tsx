import type { ReactNode } from "react";

import { ErrorBoundary, PanelErrorFallback } from "../components/ErrorBoundary";
import { FocusReturn } from "../components/FocusReturn";
import { returnFocusTo } from "../lib/focus-return";
import { t } from "../lib/i18n";
import { panelToggle } from "./use-app-panels";

// The first item a panel that opens over the transcript focuses: its current
// item (the open chat, the selected tab), else its first control.
function panelStart(root: HTMLElement, current: string): HTMLElement | null {
  return (
    root.querySelector<HTMLElement>(current) ??
    root.querySelector<HTMLElement>(
      "aside button:not([disabled]), aside input, aside [tabindex]:not([tabindex='-1'])",
    )
  );
}

/**
 * The open sidebar: the scrim that hides it at layout stage 2, where it covers
 * the transcript and takes focus, its error boundary, and, while it docks,
 * its resize handle.
 */
export function SidebarShell({
  layoutStage,
  onLeave,
  onClose,
  resizer,
  children,
}: {
  layoutStage: number | null;
  onLeave: () => void;
  onClose: () => void;
  resizer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <FocusReturn
      onLeave={onLeave}
      initialFocus={
        layoutStage === 2
          ? (root) => panelStart(root, 'aside [role="tree"] [tabindex="0"]')
          : undefined
      }
    >
      <button
        type="button"
        className="sidebar-scrim"
        aria-label={t("Hide sidebar")}
        onClick={onClose}
      />
      <div className="sidebar-shell">
        <ErrorBoundary
          region="sidebar"
          fallback={({ reset, repeated }) => (
            <PanelErrorFallback
              reset={reset}
              repeated={repeated}
              onClose={onClose}
              closeLabel={t("Hide sidebar")}
              className="w-64 border-r border-border"
            />
          )}
        >
          {children}
        </ErrorBoundary>
      </div>
      {resizer}
    </FocusReturn>
  );
}

/**
 * The open changes panel: from layout stage 1 it covers the transcript, takes
 * focus on its selected tab, and has a scrim; leaving it returns focus to its
 * top-bar toggle. While it docks it has a resize handle.
 */
export function ChangesShell({
  layoutStage,
  resetKeys,
  onClose,
  resizer,
  children,
}: {
  layoutStage: number | null;
  resetKeys: unknown[];
  onClose: () => void;
  resizer?: ReactNode;
  children: ReactNode;
}) {
  const overlay = layoutStage !== null && layoutStage >= 1;
  return (
    <FocusReturn
      onLeave={() => returnFocusTo(panelToggle("changes"))}
      initialFocus={
        overlay
          ? (root) => root.querySelector<HTMLElement>('[role="tablist"] [aria-selected="true"]')
          : undefined
      }
    >
      {overlay ? (
        <FocusReturn onLeave={() => returnFocusTo(panelToggle("changes"))}>
          <button
            type="button"
            className="right-scrim"
            aria-label={t("Close panel")}
            onClick={onClose}
          />
        </FocusReturn>
      ) : (
        resizer
      )}
      <div className="right-shell">
        <ErrorBoundary
          region="right-panel"
          resetKeys={resetKeys}
          fallback={({ reset, repeated }) => (
            <PanelErrorFallback
              reset={reset}
              repeated={repeated}
              onClose={onClose}
              closeLabel={t("Close panel")}
              className="border-l border-border bg-surface"
            />
          )}
        >
          {children}
        </ErrorBoundary>
      </div>
    </FocusReturn>
  );
}
