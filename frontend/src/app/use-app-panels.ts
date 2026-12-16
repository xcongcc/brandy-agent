import { useCallback, useRef } from "react";

import { composerField, returnFocusTo } from "../lib/focus-return";
import { usePanelLayout } from "../lib/panel-layout";
import type { PanelWidths } from "../lib/panel-widths";

/** The top-bar toggle of a panel, where focus goes when the panel closes. */
export const panelToggle = (panel: "sidebar" | "changes") => () =>
  document.querySelector<HTMLElement>(`[data-panel-toggle="${panel}"]`);

/**
 * The sidebar and the changes panel: their layout (`usePanelLayout`) at the
 * saved widths, and where
 * focus goes when the sidebar closes while it holds focus: its top-bar
 * toggle, the composer after a choice in the overlay closed it, or, after a
 * session choice, `restoreOverlay` from `useSessionFocus`.
 */
export function useAppPanels(
  uiFontSize: number | undefined,
  widths: PanelWidths,
  restoreOverlay: (target: () => HTMLElement | null) => void,
) {
  const layout = usePanelLayout(uiFontSize, widths);
  const { closeSidebarIfOverlay: closeOverlaySidebar } = layout;
  const sidebarLeave = useRef<"toggle" | "composer" | "session">("toggle");
  const closeSidebarIfOverlay = useCallback(
    (sessionChoice = false) => {
      if (closeOverlaySidebar()) sidebarLeave.current = sessionChoice ? "session" : "composer";
    },
    [closeOverlaySidebar],
  );
  const leaveSidebar = useCallback(() => {
    const target = sidebarLeave.current;
    sidebarLeave.current = "toggle";
    if (target === "session") restoreOverlay(panelToggle("sidebar"));
    else returnFocusTo(target === "composer" ? composerField : panelToggle("sidebar"));
  }, [restoreOverlay]);
  return {
    rootRef: layout.rootRef,
    layoutStage: layout.stage,
    sidebarOpen: layout.sidebarOpen,
    rightOpen: layout.rightOpen,
    setSidebarOpen: layout.setSidebarOpen,
    setRightOpen: layout.setRightOpen,
    toggleSidebar: layout.toggleSidebar,
    toggleRight: layout.toggleRight,
    closeSidebarIfOverlay,
    leaveSidebar,
  };
}
