import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_PANEL_WIDTHS, type PanelWidths, type ResizablePanel } from "../lib/panel-widths";
import { KEY_COMMIT_MS, PanelResizer } from "./PanelResizer";

// jsdom has no layout: the App root reports `rootWidth` as its zoomed clientWidth.
let rootWidth = 1280;
let host: HTMLDivElement;
let root: Root;
let commits: number[];
const resizeCallbacks: Array<() => void> = [];
class StubResizeObserver {
  constructor(callback: () => void) {
    resizeCallbacks.push(callback);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}
let leaves: number;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  resizeCallbacks.length = 0;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get() {
      return (this as HTMLElement).hasAttribute("data-layout-stage") ? rootWidth : 0;
    },
  });
  host = document.createElement("div");
  host.setAttribute("data-layout-stage", "0");
  document.body.append(host);
  root = createRoot(host);
  commits = [];
  leaves = 0;
  rootWidth = 1280;
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function render(
  panel: ResizablePanel,
  widths: PanelWidths = DEFAULT_PANEL_WIDTHS,
  otherDocked = false,
) {
  act(() =>
    root.render(
      createElement(PanelResizer, {
        panel,
        label: panel === "sidebar" ? "Resize sidebar" : "Resize right panel",
        controls: panel === "sidebar" ? "app-sidebar" : "app-right-panel",
        widths,
        otherDocked,
        onCommit: (width: number) => commits.push(width),
        onLeave: () => leaves++,
      }),
    ),
  );
  return host.querySelector<HTMLElement>('[role="separator"]')!;
}

function key(el: HTMLElement, name: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  });
}

function pointer(el: HTMLElement, type: string, clientX: number) {
  act(() => {
    el.dispatchEvent(
      new PointerEvent(type, { bubbles: true, cancelable: true, clientX, pointerId: 1, button: 0 }),
    );
  });
}

const cssWidth = (panel: ResizablePanel) =>
  host.style.getPropertyValue(panel === "sidebar" ? "--sidebar-width" : "--right-width");

describe("PanelResizer", () => {
  it("is a focusable vertical separator with its width as the value", () => {
    const handle = render("sidebar", DEFAULT_PANEL_WIDTHS, true);
    expect(handle.tabIndex).toBe(0);
    expect(handle.getAttribute("aria-label")).toBe("Resize sidebar");
    expect(handle.getAttribute("aria-controls")).toBe("app-sidebar");
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
    expect(handle.getAttribute("aria-valuenow")).toBe("280");
    expect(handle.getAttribute("aria-valuemin")).toBe("220");
    // 1280 - 360 (docked right panel) - 460 - 1.
    expect(handle.getAttribute("aria-valuemax")).toBe("440");
    rootWidth = 1150;
    const narrower = render("sidebar", { sidebar: 281, right: 360 }, true);
    expect(narrower.getAttribute("aria-valuemax")).toBe("329");
  });

  it("steps with the arrow keys and saves once the keys pause", () => {
    const handle = render("sidebar");
    handle.focus();
    key(handle, "ArrowRight");
    key(handle, "ArrowRight");
    key(handle, "ArrowLeft");
    key(handle, "ArrowRight");
    expect(handle.getAttribute("aria-valuenow")).toBe("312");
    expect(cssWidth("sidebar")).toBe("312px");
    expect(commits).toEqual([]);
    act(() => {
      vi.advanceTimersByTime(KEY_COMMIT_MS);
    });
    expect(commits).toEqual([312]);
  });

  it("grows the right panel with ArrowLeft", () => {
    const handle = render("right");
    key(handle, "ArrowLeft");
    expect(handle.getAttribute("aria-valuenow")).toBe("376");
    key(handle, "ArrowRight");
    key(handle, "ArrowRight");
    expect(handle.getAttribute("aria-valuenow")).toBe("344");
  });

  it("goes to the ends with Home and End, clamped to the layout limit", () => {
    rootWidth = 1000;
    const handle = render("sidebar");
    key(handle, "End");
    // 1000 - 620 - 1: the sidebar stays docked.
    expect(handle.getAttribute("aria-valuenow")).toBe("379");
    key(handle, "ArrowRight");
    expect(handle.getAttribute("aria-valuenow")).toBe("379");
    key(handle, "Home");
    expect(handle.getAttribute("aria-valuenow")).toBe("220");
    key(handle, "ArrowLeft");
    expect(handle.getAttribute("aria-valuenow")).toBe("220");
    act(() => {
      vi.advanceTimersByTime(KEY_COMMIT_MS);
    });
    expect(commits).toEqual([220]);
  });

  it("restores the default with Enter and with a double-click", () => {
    const handle = render("right", { sidebar: 280, right: 520 });
    key(handle, "Enter");
    expect(commits).toEqual([360]);
    render("right", { sidebar: 280, right: 500 });
    act(() => {
      handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(commits).toEqual([360, 360]);
  });

  it("saves pending keys when it loses focus", () => {
    const handle = render("sidebar");
    act(() => handle.focus());
    key(handle, "ArrowRight");
    act(() => handle.blur());
    expect(commits).toEqual([296]);
    act(() => {
      vi.advanceTimersByTime(KEY_COMMIT_MS);
    });
    expect(commits).toEqual([296]);
  });

  it("drags in zoomed CSS px and saves on release", () => {
    // UI 21 at a 1500 px window: the root is 1000 zoomed CSS px.
    vi.stubGlobal("innerWidth", 1500);
    rootWidth = 1000;
    const handle = render("sidebar");
    pointer(handle, "pointerdown", 420);
    expect(handle.hasAttribute("data-dragging")).toBe(true);
    pointer(handle, "pointermove", 480);
    // 60 screen px are 40 CSS px.
    expect(cssWidth("sidebar")).toBe("320px");
    expect(handle.getAttribute("aria-valuenow")).toBe("320");
    // Past the limit (1000 - 620 - 1) it stops.
    pointer(handle, "pointermove", 900);
    expect(cssWidth("sidebar")).toBe("379px");
    expect(commits).toEqual([]);
    pointer(handle, "pointerup", 900);
    expect(commits).toEqual([379]);
    expect(handle.hasAttribute("data-dragging")).toBe(false);
  });

  it("drags the right panel's edge to the left to widen it", () => {
    vi.stubGlobal("innerWidth", 1280);
    const handle = render("right");
    pointer(handle, "pointerdown", 900);
    pointer(handle, "pointermove", 860);
    pointer(handle, "pointerup", 860);
    expect(commits).toEqual([400]);
  });

  it("puts the width back on Escape during a drag", () => {
    vi.stubGlobal("innerWidth", 1280);
    const handle = render("sidebar");
    pointer(handle, "pointerdown", 280);
    pointer(handle, "pointermove", 340);
    expect(cssWidth("sidebar")).toBe("340px");
    key(handle, "Escape");
    expect(cssWidth("sidebar")).toBe("280px");
    expect(handle.getAttribute("aria-valuenow")).toBe("280");
    pointer(handle, "pointerup", 340);
    expect(commits).toEqual([]);
  });

  it("moves focus away when it unmounts while focused", () => {
    const handle = render("sidebar");
    act(() => handle.focus());
    act(() => root.render(null));
    act(() => {
      vi.advanceTimersByTime(32);
    });
    expect(leaves).toBe(1);
  });

  it("names its value in px", () => {
    const handle = render("sidebar");
    expect(handle.getAttribute("aria-valuetext")).toBe("280 px");
    key(handle, "ArrowRight");
    expect(handle.getAttribute("aria-valuetext")).toBe("296 px");
  });

  it("measures the widest width again when the App root resizes", () => {
    const handle = render("sidebar");
    // 1280 - 620 - 1 is above the range: the range maximum.
    expect(handle.getAttribute("aria-valuemax")).toBe("440");
    rootWidth = 1000;
    act(() => resizeCallbacks.forEach((callback) => callback()));
    expect(handle.getAttribute("aria-valuemax")).toBe("379");
    key(handle, "End");
    expect(handle.getAttribute("aria-valuenow")).toBe("379");
  });

  it("puts the saved width back when it unmounts during a drag", () => {
    vi.stubGlobal("innerWidth", 1280);
    const handle = render("sidebar");
    pointer(handle, "pointerdown", 280);
    pointer(handle, "pointermove", 380);
    expect(cssWidth("sidebar")).toBe("380px");
    act(() => root.render(null));
    expect(cssWidth("sidebar")).toBe("280px");
    expect(commits).toEqual([]);
  });

  it("saves a pending keyboard width when the page is hidden", () => {
    const handle = render("right");
    key(handle, "ArrowLeft");
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(commits).toEqual([376]);
  });
});
