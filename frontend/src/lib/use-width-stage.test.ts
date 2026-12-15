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
// queries use the unzoomed width, viewport units resolve differently per engine, and WebKit zooms rem
// in some properties only, depending on its version (P-076). Size-dependent layout reads an element's own clientWidth or clientHeight
// instead: useWidthStage, or --transcript-height for heights inside the transcript.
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
  ["a viewport unit", /(?<![\w-])\d*\.?\d+[dsl]?v(?:h|w|min|max)\b/],
  ["a Tailwind viewport size", /(?<![\w-])(?:(?:min-|max-)?[hw]|size)-(?:screen|[dsl]v[hw])\b/],
];

function findBreakpoints(text: string): string[] {
  return breakpoints.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
}

describe("the zoomed UI", () => {
  it("recognizes breakpoints and viewport units, not variant keys", () => {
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
    expect(findBreakpoints('"max-h-[70vh] overflow-auto"')).toEqual(["a viewport unit"]);
    expect(findBreakpoints("height: calc(100dvh - 2rem);")).toEqual(["a viewport unit"]);
    expect(findBreakpoints("width: .5vmin;")).toEqual(["a viewport unit"]);
    expect(findBreakpoints('"h-screen"')).toEqual(["a Tailwind viewport size"]);
    expect(findBreakpoints('"min-h-dvh"')).toEqual(["a Tailwind viewport size"]);
    expect(findBreakpoints('"size-svw max-w-lvw"')).toEqual(["a Tailwind viewport size"]);
    // Variant keys, input modality, and preference queries are allowed.
    expect(findBreakpoints('sm: "h-7 px-2.5", lg: "h-9"')).toEqual([]);
    expect(findBreakpoints('"pointer-fine:opacity-0 max-w-sm min-h-[64px]"')).toEqual([]);
    expect(findBreakpoints('"min-w-0 max-w-md max-h-lg"')).toEqual([]);
    expect(
      findBreakpoints('"max-h-48 max-h-[max(12rem,calc(var(--transcript-height)*0.7))]"'),
    ).toEqual([]);
    expect(findBreakpoints("/* vw units under body zoom differ between engines */")).toEqual([]);
    expect(findBreakpoints("const rev2vh = 1; uuid-4vw")).toEqual([]);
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

  it("has no viewport or container breakpoints or viewport units", () => {
    const found = Object.entries(sources)
      .filter(([path]) => !skipped.has(path))
      .flatMap(([path, text]) => findBreakpoints(text).map((name) => `${path}: ${name}`));
    expect(
      found,
      "Breakpoints and viewport units ignore the interface size (P-076); measure the element (clientWidth/clientHeight).",
    ).toEqual([]);
  });
});

// WKWebView does not apply the interface zoom to rem lengths in gap, row-gap, and column-gap
// (P-076), while widths and paddings scale. Tailwind resolves a gap step from a --gap-* token in
// styles.css (CSS px) before it falls back to a multiple of --spacing, a rem length, so every
// gap step in use needs a token, and no gap is written in rem. A gap read from a custom property
// (`gap-(--x)`, `gap-[var(--x)]`, `gap: var(--x)`) is not checked: its value is set elsewhere.
const gapTokens = new Set(
  [...(sources["../styles.css"] ?? "").matchAll(/^\s*--gap-([\d_]+)\s*:/gm)].map(([, key]) =>
    key!.replace("_", "."),
  ),
);
const gapStep = /(?<![\w-])gap(?:-[xy])?-(\d+(?:\.\d+)?)(?![\w.%/-])/g;
const remGaps = [
  /(?<![\w-])gap(?:-[xy])?-\[[^\]\s]*(?:\drem\b|--spacing\b)/g,
  /(?<![\w-])(?:(?:row-|column-)?gap|(?:row|column)Gap)\s*:[^;{},\n]*(?:\drem\b|--spacing\b)/g,
];

function findRemGaps(text: string, tokens = gapTokens): string[] {
  const steps = [...text.matchAll(gapStep)]
    .filter(([, step]) => step !== "0" && !tokens.has(step!))
    .map(([match]) => match);
  return [...steps, ...remGaps.flatMap((pattern) => [...text.matchAll(pattern)].map(([m]) => m))];
}

describe("gaps in the zoomed UI", () => {
  it("recognizes gap steps without a token and rem gaps", () => {
    const tokens = new Set(["1.5", "2"]);
    expect(findRemGaps('"flex gap-2 gap-0 hover:gap-x-1.5 gap-px"', tokens)).toEqual([]);
    expect(findRemGaps('"flex gap-7 data-[open]:gap-y-3.5"', tokens)).toEqual([
      "gap-7",
      "gap-y-3.5",
    ]);
    expect(findRemGaps('"gap-[8px] gap-x-[var(--gutter)]"', tokens)).toEqual([]);
    expect(findRemGaps('"gap-[0.5rem]"', tokens)).toEqual(["gap-[0.5rem"]);
    expect(findRemGaps('"gap-y-[calc(var(--spacing)*3)]"', tokens)).toEqual([
      "gap-y-[calc(var(--spacing",
    ]);
    expect(findRemGaps(".row { gap: 0.125rem; column-gap: 2px; }", tokens)).toEqual([
      "gap: 0.125rem",
    ]);
    expect(findRemGaps(".row { row-gap: calc(var(--spacing) * 2); }", tokens)).toEqual([
      "row-gap: calc(var(--spacing",
    ]);
    expect(findRemGaps('style={{ columnGap: "0.5rem", rowGap: 4 }}', tokens)).toEqual([
      'columnGap: "0.5rem',
    ]);
    // A declaration ends at a comma or line break, so a later rem length is not its value.
    expect(findRemGaps('style={{ gap: 4, padding: "1rem" }}', tokens)).toEqual([]);
    expect(findRemGaps(".row { gap: 4px\n  padding: 1rem }", tokens)).toEqual([]);
    // Tokens, other properties, and words that end in "gap" are not gaps.
    expect(findRemGaps("--gap-2: 8px; padding: 0.25rem; overlap-2 data-gap-3", tokens)).toEqual([]);
  });

  it("reads the gap tokens from the stylesheet", () => {
    expect([...gapTokens]).toEqual(expect.arrayContaining(["0.5", "1", "1.5", "2", "3"]));
  });

  it("uses gap steps that have a CSS px token and no rem gaps", () => {
    const found = Object.entries(sources)
      .filter(([path]) => !skipped.has(path))
      .flatMap(([path, text]) => findRemGaps(text).map((gap) => `${path}: ${gap}`));
    expect(
      found,
      "WKWebView does not zoom rem gaps (P-076); add a --gap-* step in styles.css or use px.",
    ).toEqual([]);
  });
});
