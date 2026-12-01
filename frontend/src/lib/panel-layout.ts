import { useCallback, useLayoutEffect, useRef, useState } from "react";

import { useWidthStage } from "./use-width-stage";

/** At or below this App root width, in zoomed CSS px, the sidebar opens over the transcript. */
export const SIDEBAR_OVERLAY_AT = 900;
/** At or below this App root width, in zoomed CSS px, the right panel opens as a sheet. */
export const RIGHT_OVERLAY_AT = 1100;

/** 0: both panels dock. 1: the right panel is a sheet. 2: both panels open over the transcript. */
export type LayoutStage = 0 | 1 | 2;

export function layoutStage(width: number): LayoutStage {
  if (width <= SIDEBAR_OVERLAY_AT) return 2;
  if (width <= RIGHT_OVERLAY_AT) return 1;
  return 0;
}

/**
 * Sidebar and right panel state for the App root.
 *
 * The stage comes from the root's own width, which is the window width divided
 * by the interface size, so a large interface size overlays the panels the
 * way a narrow window does (P-076). Attach `rootRef` to the App root and set
 * `data-layout-stage` from `stage`; styles.css keys the overlays on it.
 *
 * The sidebar starts shown when the first measured stage docks it and hidden
 * when it would open over the transcript. After that, only the user changes
 * it: a resize or a new interface size does not open or close it. The root
 * mounts after the interface size is applied, so the first measurement is
 * already zoomed.
 *
 * The returned functions keep their identity, so key handlers and menu
 * callbacks do not resubscribe when the stage changes.
 */
export function usePanelLayout(uiFontSize: number | undefined) {
  const [rootRef, stage] = useWidthStage<HTMLDivElement, LayoutStage | null>(
    layoutStage,
    null,
    uiFontSize,
  );
  // null until the first stage is known.
  const [sidebar, setSidebar] = useState<boolean | null>(null);
  const [rightOpen, setRightOpenState] = useState(false);
  const stageRef = useRef<LayoutStage | null>(null);
  const rightOpenRef = useRef(rightOpen);

  useLayoutEffect(() => {
    rightOpenRef.current = rightOpen;
  }, [rightOpen]);

  useLayoutEffect(() => {
    stageRef.current = stage;
    // The functional update makes the first-stage default idempotent.
    if (stage !== null) setSidebar((open) => open ?? stage < 2);
  }, [stage]);

  const setSidebarOpen = useCallback((open: boolean) => setSidebar(open), []);
  const setRightOpen = useCallback((open: boolean) => setRightOpenState(open), []);
  // With both panels overlaying, opening one closes the other.
  const toggleSidebar = useCallback(() => {
    const rightOverlay = stageRef.current === 2 && rightOpenRef.current;
    setSidebar((open) => rightOverlay || !open);
    if (stageRef.current === 2) setRightOpenState(false);
  }, []);
  const toggleRight = useCallback(() => {
    setRightOpenState((open) => !open);
    if (stageRef.current === 2 && !rightOpenRef.current) setSidebar(false);
  }, []);
  /** Closes the sidebar after a choice in it, but only when it covers the transcript. */
  const closeSidebarIfOverlay = useCallback(() => {
    if (stageRef.current === 2) setSidebar(false);
  }, []);

  return {
    rootRef,
    stage,
    // Resizing can bring two open panels into overlay mode. Prefer the right
    // panel without losing the sidebar's open state for wider layouts.
    sidebarOpen: (sidebar ?? false) && !(stage === 2 && rightOpen),
    rightOpen,
    setSidebarOpen,
    setRightOpen,
    toggleSidebar,
    toggleRight,
    closeSidebarIfOverlay,
  };
}
