import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fitStage, usePanelLayout } from "./panel-layout";
import { DEFAULT_PANEL_WIDTHS, panelFit, type PanelWidths } from "./panel-widths";

// jsdom has no layout or ResizeObserver: the test sets the root width and fires the callbacks.
const resizeCallbacks: Array<() => void> = [];
class StubResizeObserver {
  constructor(callback: () => void) {
    resizeCallbacks.push(callback);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

let width = 1280;
let host: HTMLDivElement;
let root: Root;
let layout: ReturnType<typeof usePanelLayout>;
let widths: PanelWidths = DEFAULT_PANEL_WIDTHS;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  resizeCallbacks.length = 0;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get() {
      return (this as HTMLElement).dataset.root ? width : 0;
    },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  widths = DEFAULT_PANEL_WIDTHS;
  act(() => root.unmount());
  host.remove();
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  vi.unstubAllGlobals();
});

function Harness() {
  layout = usePanelLayout(14, widths);
  return createElement("div", {
    ref: layout.rootRef,
    "data-root": "1",
    "data-layout-stage": layout.stage ?? undefined,
  });
}

function start(at: number) {
  width = at;
  act(() => root.render(createElement(Harness)));
}

function resize(next: number) {
  width = next;
  act(() => resizeCallbacks.forEach((callback) => callback()));
}

describe("panelFit", () => {
  const stageAt = (width: number, at: PanelWidths = DEFAULT_PANEL_WIDTHS) =>
    fitStage(panelFit(width, at));

  it("overlays the right panel at 1100 and the sidebar at 900 at the default widths", () => {
    expect(stageAt(1101)).toBe(0);
    expect(stageAt(1100)).toBe(1);
    expect(stageAt(901)).toBe(1);
    expect(stageAt(900)).toBe(2);
    // The right panel docks alone in the whole of stage 1.
    expect(panelFit(901, DEFAULT_PANEL_WIDTHS)).toBe("either");
    expect(panelFit(1100, DEFAULT_PANEL_WIDTHS)).toBe("either");
  });

  it("moves the switches with the panel widths to keep the transcript minimums", () => {
    const wide = { sidebar: 400, right: 600 };
    // The sidebar docks above 400 + 620, both above 400 + 600 + 460.
    expect(panelFit(1020, wide)).toBe("none");
    expect(panelFit(1021, wide)).toBe("sidebar");
    // The right panel alone needs more than 600 + 460.
    expect(panelFit(1060, wide)).toBe("sidebar");
    expect(panelFit(1061, wide)).toBe("either");
    expect(panelFit(1460, wide)).toBe("either");
    expect(panelFit(1461, wide)).toBe("both");
    const narrow = { sidebar: 220, right: 280 };
    expect(panelFit(840, narrow)).toBe("none");
    expect(panelFit(841, narrow)).toBe("either");
    expect(panelFit(960, narrow)).toBe("either");
    expect(panelFit(961, narrow)).toBe("both");
  });
});

describe("usePanelLayout", () => {
  it("starts with the sidebar hidden when it would overlay", () => {
    // A 960 px window at UI 22.
    start(611);
    expect(layout.stage).toBe(2);
    expect(layout.sidebarOpen).toBe(false);
    expect(host.querySelector("[data-layout-stage]")?.getAttribute("data-layout-stage")).toBe("2");
  });

  it("starts with the sidebar shown when it docks and keeps it on resize", () => {
    start(1280);
    expect(layout.stage).toBe(0);
    expect(layout.sidebarOpen).toBe(true);
    expect(layout.rightOpen).toBe(false);

    resize(611);
    expect(layout.stage).toBe(2);
    expect(layout.sidebarOpen).toBe(true);

    // With both panels overlaying, opening one closes the other.
    act(() => layout.toggleRight());
    expect(layout.rightOpen).toBe(true);
    expect(layout.sidebarOpen).toBe(false);
    act(() => layout.toggleSidebar());
    expect(layout.sidebarOpen).toBe(true);
    expect(layout.rightOpen).toBe(false);
  });

  it("shows only the right overlay on shrink and restores both docked panels on expansion", () => {
    start(1280);
    act(() => layout.toggleRight());
    expect(layout.sidebarOpen).toBe(true);
    expect(layout.rightOpen).toBe(true);

    resize(900);
    expect(layout.sidebarOpen).toBe(false);
    expect(layout.rightOpen).toBe(true);

    resize(1280);
    expect(layout.sidebarOpen).toBe(true);
    expect(layout.rightOpen).toBe(true);

    resize(900);
    act(() => layout.toggleSidebar());
    expect(layout.sidebarOpen).toBe(true);
    expect(layout.rightOpen).toBe(false);
  });

  it.each(["close button", "shortcut"])(
    "keeps the sidebar hidden after closing the right overlay by %s",
    (source) => {
      start(1280);
      act(() => layout.toggleRight());
      resize(800);
      expect(layout.sidebarOpen).toBe(false);
      expect(layout.rightOpen).toBe(true);

      act(() => {
        if (source === "close button") layout.setRightOpen(false);
        else layout.toggleRight();
      });
      expect(layout.sidebarOpen).toBe(false);
      expect(layout.rightOpen).toBe(false);

      // Widening docks the sidebar the narrow layout hid.
      resize(1280);
      expect(layout.sidebarOpen).toBe(true);
      expect(layout.rightOpen).toBe(false);
    },
  );

  it("shows the sidebar the user opens at stage 2 and closes the right overlay", () => {
    start(1280);
    act(() => layout.toggleRight());
    resize(800);
    act(() => layout.setRightOpen(false));
    act(() => layout.toggleRight());
    expect(layout.rightOpen).toBe(true);

    act(() => layout.toggleSidebar());
    expect(layout.sidebarOpen).toBe(true);
    expect(layout.rightOpen).toBe(false);

    resize(1280);
    expect(layout.sidebarOpen).toBe(true);
  });

  it("docks the sidebar on widening after it was hidden by the narrow layout", () => {
    // Hidden at launch because it would overlay.
    start(611);
    expect(layout.sidebarOpen).toBe(false);
    resize(1000);
    expect(layout.stage).toBe(1);
    expect(layout.sidebarOpen).toBe(true);

    // Hidden after a choice in the overlay.
    resize(800);
    expect(layout.sidebarOpen).toBe(true);
    act(() => {
      layout.closeSidebarIfOverlay();
    });
    expect(layout.sidebarOpen).toBe(false);
    resize(1280);
    expect(layout.sidebarOpen).toBe(true);
  });

  it("keeps a sidebar the user closed at stage 2 closed on widening", () => {
    start(1280);
    resize(800);
    expect(layout.sidebarOpen).toBe(true);
    act(() => layout.toggleSidebar());
    expect(layout.sidebarOpen).toBe(false);
    resize(1280);
    expect(layout.sidebarOpen).toBe(false);

    // Closed through the scrim after the right overlay had hidden it.
    act(() => layout.toggleSidebar());
    act(() => layout.toggleRight());
    resize(800);
    act(() => layout.setRightOpen(false));
    act(() => layout.toggleSidebar());
    expect(layout.sidebarOpen).toBe(true);
    act(() => layout.setSidebarOpen(false));
    resize(1280);
    expect(layout.sidebarOpen).toBe(false);
  });

  it("keeps the sidebar when the right panel opens as a sheet", () => {
    start(1000);
    expect(layout.stage).toBe(1);
    expect(layout.sidebarOpen).toBe(true);
    act(() => layout.toggleRight());
    expect(layout.rightOpen).toBe(true);
    expect(layout.sidebarOpen).toBe(true);
  });

  it("docks the right panel when the sidebar is explicitly closed at a fixed 1000 px", () => {
    start(1000);
    const { setSidebarOpen, setRightOpen, toggleSidebar, toggleRight, closeSidebarIfOverlay } =
      layout;
    const observerCount = resizeCallbacks.length;
    act(() => toggleRight());
    expect(layout.stage).toBe(1);
    act(() => toggleSidebar());
    expect(layout.stage).toBe(0);
    expect(layout.sidebarOpen).toBe(false);
    expect(layout.rightOpen).toBe(true);
    expect(host.querySelector("[data-layout-stage]")?.getAttribute("data-layout-stage")).toBe("0");
    expect(closeSidebarIfOverlay()).toBe(false);

    act(() => toggleRight());
    expect(layout.rightOpen).toBe(false);
    expect(layout.stage).toBe(0);
    act(() => toggleRight());
    act(() => setSidebarOpen(true));
    expect(layout.stage).toBe(1);
    expect(layout.sidebarOpen).toBe(true);
    expect(layout.rightOpen).toBe(true);
    act(() => setSidebarOpen(false));
    expect(layout.stage).toBe(0);
    expect(layout.rightOpen).toBe(true);
    expect(resizeCallbacks).toHaveLength(observerCount);
    expect(layout.setSidebarOpen).toBe(setSidebarOpen);
    expect(layout.setRightOpen).toBe(setRightOpen);
    expect(layout.toggleSidebar).toBe(toggleSidebar);
    expect(layout.toggleRight).toBe(toggleRight);
    expect(layout.closeSidebarIfOverlay).toBe(closeSidebarIfOverlay);
  });

  it("applies the closed-sidebar exception only at measured stage 1", () => {
    start(1101);
    act(() => layout.setSidebarOpen(false));
    act(() => layout.setRightOpen(true));
    for (const [at, stage] of [
      [1101, 0],
      [1100, 0],
      [901, 0],
      [900, 2],
      [901, 0],
      [1100, 0],
      [1101, 0],
    ] as const) {
      resize(at);
      expect(layout.stage).toBe(stage);
      expect(layout.sidebarOpen).toBe(false);
      expect(layout.rightOpen).toBe(true);
    }
    resize(900);
    act(() => layout.setSidebarOpen(true));
    expect(layout.stage).toBe(2);
    expect(layout.rightOpen).toBe(false);
    resize(901);
    expect(layout.stage).toBe(1);
    resize(1100);
    expect(layout.stage).toBe(1);
    resize(1101);
    expect(layout.stage).toBe(0);
  });

  it("restores an automatically hidden sidebar at measured stage 1 even with the right panel open", () => {
    start(1000);
    act(() => layout.setRightOpen(true));
    resize(900);
    expect(layout.sidebarOpen).toBe(false);
    expect(layout.stage).toBe(2);
    resize(1000);
    expect(layout.sidebarOpen).toBe(true);
    expect(layout.rightOpen).toBe(true);
    expect(layout.stage).toBe(1);
  });

  it("closes the sidebar after a choice only when it overlays", () => {
    start(1280);
    act(() => {
      layout.closeSidebarIfOverlay();
    });
    expect(layout.sidebarOpen).toBe(true);

    resize(800);
    act(() => {
      layout.closeSidebarIfOverlay();
    });
    expect(layout.sidebarOpen).toBe(false);
  });

  it("keeps the toggles stable across stages", () => {
    start(1280);
    const { toggleSidebar, toggleRight, closeSidebarIfOverlay, setSidebarOpen, setRightOpen } =
      layout;
    resize(611);
    expect(layout.toggleSidebar).toBe(toggleSidebar);
    expect(layout.toggleRight).toBe(toggleRight);
    expect(layout.closeSidebarIfOverlay).toBe(closeSidebarIfOverlay);
    expect(layout.setSidebarOpen).toBe(setSidebarOpen);
    expect(layout.setRightOpen).toBe(setRightOpen);

    // The captured toggle uses the stage-2 rule.
    act(() => toggleRight());
    expect(layout.rightOpen).toBe(true);
    expect(layout.sidebarOpen).toBe(false);
  });

  it("measures again when the widths change at the same root width", () => {
    start(1150);
    act(() => layout.setRightOpen(true));
    expect(layout.stage).toBe(0);
    // A wider right panel no longer fits beside the sidebar: it becomes a sheet.
    widths = { sidebar: 280, right: 480 };
    act(() => root.render(createElement(Harness)));
    expect(layout.stage).toBe(1);
    expect(layout.sidebarOpen).toBe(true);
    // Closing the sidebar docks it: 1150 > 480 + 460.
    act(() => layout.setSidebarOpen(false));
    expect(layout.stage).toBe(0);
  });

  it("keeps the right panel a sheet with the sidebar closed when it cannot dock alone", () => {
    widths = { sidebar: 220, right: 600 };
    start(1000);
    act(() => layout.setSidebarOpen(false));
    act(() => layout.setRightOpen(true));
    // 1000 > 220 + 620 docks the sidebar, but 1000 <= 600 + 460.
    expect(layout.stage).toBe(1);
    resize(1061);
    expect(layout.stage).toBe(0);
  });
});
