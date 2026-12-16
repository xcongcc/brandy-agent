import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

import { panelFit, type PanelFit, type PanelWidths } from "./panel-widths";
import { useWidthStage } from "./use-width-stage";

/** 0: both panels dock. 1: the right panel is a sheet. 2: both panels open over the transcript. */
export type LayoutStage = 0 | 1 | 2;

/** The measured stage of a fit, before the closed-sidebar exception. */
export function fitStage(fit: PanelFit): LayoutStage {
  if (fit === "none") return 2;
  return fit === "both" ? 0 : 1;
}

/**
 * Sidebar state. "auto-hidden" means the sidebar would be open, but the narrow
 * layout hid it: only one panel opens over the transcript at a time, and a
 * session that starts narrow does not cover the transcript.
 */
type SidebarState = "open" | "closed" | "auto-hidden";

/**
 * Sidebar and right panel state for the App root.
 *
 * The stage comes from the root's own width, which is the window width divided
 * by the interface size, so a large interface size overlays the panels the
 * way a narrow window does (P-076). Attach `rootRef` to the App root and set
 * `data-layout-stage` from `stage`; styles.css keys the overlays on it.
 * Which panels dock depends on their widths as well (`panelFit`): a wider
 * panel needs a wider root. When the fit is "either" and the user explicitly
 * closes the sidebar, the right panel has room to dock, so the effective
 * stage is 0. Transitions continue to use the measured stage.
 *
 * At stage 2 at most one panel is open. Opening or keeping the right panel
 * there, or choosing an item in the sidebar overlay, hides the sidebar
 * automatically; closing the right panel does not bring it back. While the
 * layout stays narrow the sidebar shows again only when the user opens it.
 * When the layout widens to a docked stage, an automatically hidden sidebar
 * docks again; a sidebar the user closed stays closed. The first measurement
 * starts the sidebar open when it docks and automatically hidden when it would
 * overlay. The root mounts after the interface size is applied, so the first
 * measurement is already zoomed.
 *
 * The returned functions keep their identity, so key handlers and menu
 * callbacks do not resubscribe when the stage changes.
 */
export function usePanelLayout(uiFontSize: number | undefined, widths: PanelWidths) {
  const { sidebar: sidebarWidth, right: rightWidth } = widths;
  // A new function per width pair re-attaches the observer and measures again.
  const fitOf = useMemo(
    () => (width: number) => panelFit(width, { sidebar: sidebarWidth, right: rightWidth }),
    [sidebarWidth, rightWidth],
  );
  const [rootRef, fit] = useWidthStage<HTMLDivElement, PanelFit | null>(fitOf, null, uiFontSize);
  const measuredStage = fit === null ? null : fitStage(fit);
  // null until the first stage is known.
  const [sidebar, setSidebar] = useState<SidebarState | null>(null);
  const [rightOpen, setRightOpenState] = useState(false);
  const stageRef = useRef<LayoutStage | null>(null);

  useLayoutEffect(() => {
    stageRef.current = measuredStage;
    if (measuredStage === null) return;
    setSidebar((state) => {
      if (state === null) return measuredStage < 2 ? "open" : "auto-hidden";
      if (measuredStage === 2 && rightOpen && state === "open") return "auto-hidden";
      if (measuredStage < 2 && state === "auto-hidden") return "open";
      return state;
    });
  }, [measuredStage, rightOpen]);

  const setSidebarOpen = useCallback((open: boolean) => {
    setSidebar(open ? "open" : "closed");
    if (open && stageRef.current === 2) setRightOpenState(false);
  }, []);
  const setRightOpen = useCallback((open: boolean) => setRightOpenState(open), []);
  const toggleSidebar = useCallback(() => {
    setSidebar((state) => (state === "open" ? "closed" : "open"));
    if (stageRef.current === 2) setRightOpenState(false);
  }, []);
  const toggleRight = useCallback(() => setRightOpenState((open) => !open), []);
  /**
   * Closes the sidebar after a choice in it, but only when it covers the
   * transcript. Returns whether it did, so the caller can move focus.
   */
  const closeSidebarIfOverlay = useCallback(() => {
    if (stageRef.current !== 2) return false;
    setSidebar((state) => (state === "open" ? "auto-hidden" : state));
    return true;
  }, []);

  return {
    rootRef,
    stage: fit === "either" && sidebar === "closed" ? 0 : measuredStage,
    // The effect above hides the sidebar after the commit that opens the right
    // panel at stage 2; this keeps that commit to one overlay as well.
    sidebarOpen: sidebar === "open" && !(measuredStage === 2 && rightOpen),
    rightOpen,
    setSidebarOpen,
    setRightOpen,
    toggleSidebar,
    toggleRight,
    closeSidebarIfOverlay,
  };
}
