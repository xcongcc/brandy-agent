import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { frontendSources } from "./source-files";
import { useWidthStage } from "./use-width-stage";

// jsdom has no layout or ResizeObserver: the test sets widths and fires the callbacks.
type Observer = { callback: () => void; elements: Element[]; disconnected: boolean };
const observers: Observer[] = [];
class StubResizeObserver {
  private entry: Observer;
  constructor(callback: () => void) {
    this.entry = { callback, elements: [], disconnected: false };
    observers.push(this.entry);
  }
  observe(el: Element) {
    this.entry.elements.push(el);
  }
  unobserve() {}
  disconnect() {
    this.entry.disconnected = true;
  }
}

let width = 0;
let host: HTMLDivElement;
let root: Root;
let renders = 0;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  observers.length = 0;
  renders = 0;
  width = 500;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get() {
      return (this as HTMLElement).dataset.measured ? width : 0;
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
});

const wide = (w: number) => (w >= 400 ? "wide" : "narrow");

let showLater: (show: boolean) => void = () => {};

function Probe({ remeasureKey, late = false }: { remeasureKey?: number; late?: boolean }) {
  renders += 1;
  const [ref, stage] = useWidthStage<HTMLDivElement, "wide" | "narrow">(wide, "wide", remeasureKey);
  const [show, setShow] = useState(!late);
  showLater = setShow;
  return createElement(
    "div",
    { "data-stage": stage },
    show ? createElement("div", { ref, "data-measured": "1" }) : null,
  );
}

const stage = () => host.querySelector<HTMLElement>("[data-stage]")!.dataset.stage;
const live = () => observers.filter((o) => !o.disconnected);
function resize(next: number) {
  width = next;
  act(() => live().forEach((o) => o.callback()));
}

describe("useWidthStage", () => {
  it("measures on attach and follows ResizeObserver callbacks", () => {
    width = 300;
    act(() => root.render(createElement(Probe)));
    expect(stage()).toBe("narrow");
    expect(live()).toHaveLength(1);
    resize(450);
    expect(stage()).toBe("wide");
  });

  it("does not re-render when the stage stays the same", () => {
    act(() => root.render(createElement(Probe)));
    const before = renders;
    resize(480);
    resize(420);
    expect(renders).toBe(before);
    resize(100);
    expect(renders).toBeGreaterThan(before);
  });

  it("disconnects on unmount", () => {
    act(() => root.render(createElement(Probe)));
    const [observer] = observers;
    act(() => root.render(createElement("div")));
    expect(observer!.disconnected).toBe(true);
  });

  it("observes an element that mounts after the first render", () => {
    width = 200;
    act(() => root.render(createElement(Probe, { late: true })));
    expect(stage()).toBe("wide");
    expect(observers).toHaveLength(0);
    act(() => showLater(true));
    expect(stage()).toBe("narrow");
    expect(live()).toHaveLength(1);
  });

  it("measures again when the key changes, without a ResizeObserver callback", () => {
    act(() => root.render(createElement(Probe, { remeasureKey: 14 })));
    expect(stage()).toBe("wide");
    const [first] = observers;
    // A zoom-only change that the observer does not report.
    width = 320;
    act(() => root.render(createElement(Probe, { remeasureKey: 22 })));
    expect(stage()).toBe("narrow");
    expect(first!.disconnected).toBe(true);
    expect(live()).toHaveLength(1);
  });
});

// The interface size zooms the page. Viewport media queries ignore that zoom, WebKit container
// queries use the unzoomed width, and WebKit does not zoom rem (P-076). Size-dependent layout
// reads an element's own clientWidth through useWidthStage instead.
const sources = frontendSources();
const skipped = new Set(["../lib/cn-tables.ts", "../mygo.ts"]);

const breakpoints: Array<[string, RegExp]> = [
  ["a width or height media query", /@media[^{]*\b(?:min|max)-(?:width|height)\b/],
  ["a width or height matchMedia", /matchMedia\(\s*["'`][^"'`]*\b(?:min|max)-(?:width|height)/],
  ["a Tailwind responsive variant", /(?<![\w@-])(?:max-)?(?:sm|md|lg|xl|2xl):[\w[@!-]/],
  [
    "a Tailwind container query",
    /(?<![\w-])@(?:container\b|(?:min-|max-)?(?:\[|(?:3xs|2xs|xs|sm|md|lg|xl|[2-7]xl):))/,
  ],
  ["a CSS container", /(?<![\w-])container-(?:type|name)\s*:/],
  ["an arbitrary Tailwind breakpoint", /(?<![\w@-])(?:min|max)-\[/],
];

function findBreakpoints(text: string): string[] {
  return breakpoints.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
}

describe("the zoomed UI", () => {
  it("recognizes breakpoints and not variant keys", () => {
    expect(findBreakpoints('className="grid sm:grid-cols-3"')).toEqual([
      "a Tailwind responsive variant",
    ]);
    expect(findBreakpoints('"max-md:hidden"')).toEqual(["a Tailwind responsive variant"]);
    expect(findBreakpoints('"@container mx-auto"')).toEqual(["a Tailwind container query"]);
    expect(findBreakpoints('"hidden @[26rem]:inline"')).toEqual(["a Tailwind container query"]);
    expect(findBreakpoints('"hidden @min-md:inline"')).toEqual(["a Tailwind container query"]);
    expect(findBreakpoints('"flex @max-lg:hidden"')).toEqual(["a Tailwind container query"]);
    expect(findBreakpoints('"@min-[475px]:flex"')).toEqual(["a Tailwind container query"]);
    expect(findBreakpoints('"@max-[30rem]:hidden"')).toEqual(["a Tailwind container query"]);
    expect(findBreakpoints(".toolbar { container-type: inline-size; }")).toEqual([
      "a CSS container",
    ]);
    expect(findBreakpoints(".toolbar { container-name: bar; }")).toEqual(["a CSS container"]);
    expect(findBreakpoints('"min-[640px]:flex"')).toEqual(["an arbitrary Tailwind breakpoint"]);
    expect(findBreakpoints("@media (max-width: 900px) {")).toEqual([
      "a width or height media query",
    ]);
    expect(findBreakpoints('window.matchMedia("(max-width: 900px)")')).toEqual([
      "a width or height matchMedia",
    ]);
    // Variant keys, input modality, and preference queries are allowed.
    expect(findBreakpoints('sm: "h-7 px-2.5", lg: "h-9"')).toEqual([]);
    expect(findBreakpoints('"pointer-fine:opacity-0 max-w-sm min-h-[64px]"')).toEqual([]);
    expect(findBreakpoints('"min-w-0 max-w-md max-h-lg"')).toEqual([]);
    expect(findBreakpoints("const containerRef = useRef(null); container.clientWidth")).toEqual([]);
    expect(findBreakpoints('{ containerType: "inline-size" }')).toEqual([]);
    expect(findBreakpoints('matchMedia("(prefers-color-scheme: dark)")')).toEqual([]);
    expect(findBreakpoints("@media (prefers-reduced-motion: reduce) {")).toEqual([]);
  });

  it("reads every source file, stylesheets included", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    expect(
      Object.entries(sources)
        .filter(([, text]) => !text.trim())
        .map(([path]) => path),
    ).toEqual([]);
    expect(sources["../styles.css"]).toMatch(/--ui-scale/);
  });

  it("has no viewport or container breakpoints", () => {
    const found = Object.entries(sources)
      .filter(([path]) => !skipped.has(path))
      .flatMap(([path, text]) => findBreakpoints(text).map((name) => `${path}: ${name}`));
    expect(
      found,
      "Breakpoints ignore the interface size (P-076); measure the element with useWidthStage.",
    ).toEqual([]);
  });
});
