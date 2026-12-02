import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale, t } from "../lib/i18n";
import { setPlatform } from "../lib/platform";
import { TOPBAR_STAGE1_BELOW, TOPBAR_STAGE2_BELOW, TopBar } from "./TopBar";

// jsdom has no layout or ResizeObserver: the test sets the header width and fires the callbacks.
const resizeCallbacks: Array<() => void> = [];
class StubResizeObserver {
  constructor(callback: () => void) {
    resizeCallbacks.push(callback);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

let width = 1200;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  resizeCallbacks.length = 0;
  width = 1200;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get() {
      return this.tagName === "HEADER" ? width : 0;
    },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  vi.unstubAllGlobals();
  setLocale("en");
  setPlatform("");
});

function render(props: { sidebarOpen?: boolean; preview?: boolean; path?: string } = {}) {
  act(() =>
    root.render(
      createElement(TopBar, {
        workspace: { path: props.path ?? "/repo", lastOpened: "" },
        title: "A long chat title",
        state: "needs-input",
        rightOpen: false,
        sidebarOpen: props.sidebarOpen ?? true,
        preview: props.preview ?? true,
        onPalette: () => {},
        onToggleRight: () => {},
        onToggleSidebar: () => {},
      }),
    ),
  );
}

function resize(next: number) {
  width = next;
  act(() => resizeCallbacks.forEach((callback) => callback()));
}

const header = () => host.querySelector("header")!;
const commands = () =>
  [...header().querySelectorAll("button")].find((b) => b.textContent?.includes(t("Commands")))!;
const commandsLabel = () =>
  [...commands().querySelectorAll("span")].find((s) => s.textContent === t("Commands"))!;
const actions = () => header().querySelector('[data-slot="topbar-actions"]')!;

describe("TopBar shortcut", () => {
  it.each([
    ["darwin", "⌘K"],
    ["windows", "Ctrl+K"],
    ["linux", "Ctrl+K"],
  ])("shows the Commands shortcut for %s", (platform, shortcut) => {
    setPlatform(platform);
    render();
    expect(header().dataset.topbarStage).toBe("0");
    expect(commands().querySelector("kbd")?.textContent).toBe(shortcut);
    expect(commands().querySelector("svg.lucide-command")).toBeNull();
  });
});

describe("TopBar project name", () => {
  it.each([
    ["windows", "C:\\Users\\me\\api", "api"],
    ["windows", "\\\\nas\\team\\ledger\\", "ledger"],
    ["windows", "D:\\", "D:\\"],
    ["linux", "/home/me/api", "api"],
    ["darwin", "/Users/me/a\\b", "a\\b"],
  ])("on %s shows %s as %s", (platform, path, name) => {
    setPlatform(platform);
    render({ path });
    expect(header().textContent).toContain(name);
    if (name !== path) expect(header().textContent).not.toContain(path);
  });
});

describe("TopBar stages", () => {
  it("collapses by the header's own width", () => {
    render();
    expect(header().dataset.topbarStage).toBe("0");
    expect(header().classList).toContain("group/topbar");
    expect(commandsLabel().classList).not.toContain("sr-only");
    expect(commands().querySelector("kbd")).not.toBeNull();
    expect(header().textContent).toContain(t("Preview"));

    resize(TOPBAR_STAGE1_BELOW);
    expect(header().dataset.topbarStage).toBe("0");

    // Stage 1 hides only the companion name, which App keys on data-topbar-stage.
    resize(TOPBAR_STAGE1_BELOW - 1);
    expect(header().dataset.topbarStage).toBe("1");
    expect(commandsLabel().classList).not.toContain("sr-only");
    expect(header().textContent).toContain(t("Preview"));

    resize(TOPBAR_STAGE2_BELOW);
    expect(header().dataset.topbarStage).toBe("1");

    resize(TOPBAR_STAGE2_BELOW - 1);
    expect(header().dataset.topbarStage).toBe("2");

    // A 344 px browser window at UI 14, the design floor.
    resize(344);
    expect(header().dataset.topbarStage).toBe("2");
    expect(commandsLabel().classList).toContain("sr-only");
    expect(commands().querySelector("kbd")).toBeNull();
    expect(header().textContent).not.toContain(t("Preview"));
    expect(header().textContent).toContain(t("Needs input"));
    expect(header().className).toMatch(/(^|\s)pr-3(\s|$)/);
    expect(header().className).toMatch(/(^|\s)gap-2(\s|$)/);
    expect(actions().className).toMatch(/(^|\s)gap-1(\s|$)/);

    resize(1200);
    expect(header().dataset.topbarStage).toBe("0");
    expect(commandsLabel().classList).not.toContain("sr-only");
  });

  it("keeps the title the only flexible item and the actions from shrinking", () => {
    render();
    const title = header().querySelector('[data-slot="topbar-title"]')!;
    expect(title.classList).toContain("flex-1");
    expect(title.classList).toContain("min-w-0");
    expect(actions().classList).toContain("shrink-0");
  });

  it("keeps the traffic-light inset at stage 2 when the sidebar is closed", () => {
    render({ sidebarOpen: false });
    resize(331);
    expect(header().dataset.topbarStage).toBe("2");
    expect(header().className).toContain("pl-[calc(var(--mygo-titlebar-inset-left,0px)+16px)]");
    expect(header().className).not.toMatch(/(^|\s)(px|pl)-3(\s|$)/);
  });

  it.each(["en", "zh"] as const)(
    "names every button and uses no native title tooltips (%s)",
    (lang) => {
      setLocale(lang);
      render();
      for (const stage of [1200, 331]) {
        resize(stage);
        expect(header().querySelectorAll("[title]")).toHaveLength(0);
        for (const button of header().querySelectorAll("button")) {
          const name = button.getAttribute("aria-label") || button.textContent?.trim();
          expect(name).toBeTruthy();
        }
        expect(commands().textContent).toContain(t("Commands"));
      }
    },
  );
});
