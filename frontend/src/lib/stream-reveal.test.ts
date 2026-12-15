import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LAG_TIME_CONSTANT_MS,
  revealCut,
  stepReveal,
  useStreamReveal,
  type RevealState,
} from "./stream-reveal";

describe("stepReveal", () => {
  const start: RevealState = { shown: 0, seen: 0, rate: 0 };

  it("shows a steady stream at the pace it arrives", () => {
    // 15 characters per 16 ms frame, for two seconds.
    let state = start;
    let target = 0;
    for (let i = 0; i < 125; i++) {
      target += 15;
      state = stepReveal(state, target, 16);
    }
    // At most a few frames behind once the rate is known.
    expect(target - state.shown).toBeLessThan(15 * 4);
  });

  it("spreads a burst over the frames until the next one and lags about one burst at most", () => {
    // 1,200 characters every 300 ms.
    let state = start;
    let target = 0;
    const perFrame: number[] = [];
    for (let frame = 0; frame < 19 * 6; frame++) {
      if (frame % 19 === 0) target += 1200;
      const before = state.shown;
      state = stepReveal(state, target, 16);
      perFrame.push(state.shown - before);
      // About one burst behind at most.
      expect(target - state.shown).toBeLessThanOrEqual(1200 * 1.25);
    }
    // After the rate settles, every frame of a burst shows something and no
    // frame shows the whole burst.
    const settled = perFrame.slice(19 * 3);
    expect(settled.filter((n) => n === 0).length).toBeLessThan(settled.length / 3);
    expect(Math.max(...settled)).toBeLessThan(400);
  });

  it("drains a backlog within a few lag time constants", () => {
    let state = stepReveal(start, 5000, 16);
    let elapsed = 16;
    while (state.shown < 5000) {
      state = stepReveal(state, 5000, 16);
      elapsed += 16;
    }
    expect(elapsed).toBeLessThanOrEqual(LAG_TIME_CONSTANT_MS * 5);
    expect(state.shown).toBe(5000);
  });

  it("shows at least one character per frame and snaps to a shorter text", () => {
    expect(stepReveal({ shown: 10, seen: 11, rate: 0 }, 11, 16).shown).toBe(11);
    expect(stepReveal({ shown: 10, seen: 10, rate: 1 }, 4, 16)).toEqual({
      shown: 4,
      seen: 4,
      rate: 1,
    });
  });
});

describe("revealCut", () => {
  it("does not split a surrogate pair", () => {
    const text = "a😀b";
    expect(revealCut(text, 2)).toBe(3);
    expect(revealCut(text, 1)).toBe(1);
    expect(revealCut(text, 99)).toBe(4);
  });
});

describe("useStreamReveal", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  let now = 0;
  const frame = () =>
    act(() => {
      const due = [...frames.values()];
      frames.clear();
      now += 16;
      for (const callback of due) callback(now);
    });

  function Probe({ text, streaming }: { text: string; streaming: boolean }) {
    return createElement("p", null, useStreamReveal(text, streaming));
  }
  const render = (text: string, streaming: boolean) =>
    act(() => root!.render(createElement(Probe, { text, streaming })));
  const shown = () => container.textContent ?? "";

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    frames.clear();
    container.remove();
    vi.unstubAllGlobals();
  });

  const burst = "word ".repeat(200);

  it("shows text present at mount at once and reveals a burst over frames", () => {
    render("Hello", true);
    expect(shown()).toBe("Hello");
    render(`Hello${burst}`, true);
    expect(shown()).toBe("Hello");
    frame();
    const first = shown().length;
    expect(first).toBeGreaterThan(5);
    expect(first).toBeLessThan(burst.length);
    for (let i = 0; i < 60; i++) frame();
    expect(shown()).toBe(`Hello${burst}`);
  });

  it("shows everything at once when the stream ends", () => {
    render("Hello", true);
    render(`Hello${burst}`, true);
    frame();
    expect(shown().length).toBeLessThan(burst.length);
    render(`Hello${burst}`, false);
    expect(shown()).toBe(`Hello${burst}`);
    expect(frames.size).toBe(0);
  });

  it("stops the frame loop while nothing arrives and wakes on new text", () => {
    render("Hello", true);
    render(`Hello${burst}`, true);
    for (let i = 0; i < 60; i++) frame();
    expect(shown()).toBe(`Hello${burst}`);
    // Everything is shown and nothing arrived for more than 100 ms: the loop
    // stops, as when pi exits mid-reply and the reply never ends.
    expect(frames.size).toBe(0);
    now += 5000;
    render(`Hello${burst}${burst}`, true);
    expect(frames.size).toBe(1);
    frame();
    expect(shown().length).toBeGreaterThan(`Hello${burst}`.length);
    expect(shown().length).toBeLessThan(`Hello${burst}${burst}`.length);
    for (let i = 0; i < 60; i++) frame();
    expect(shown()).toBe(`Hello${burst}${burst}`);
    expect(frames.size).toBe(0);
  });

  it("does not pace with reduced motion", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
    }));
    render("Hello", true);
    render(`Hello${burst}`, true);
    expect(shown()).toBe(`Hello${burst}`);
    expect(frames.size).toBe(0);
  });
});
