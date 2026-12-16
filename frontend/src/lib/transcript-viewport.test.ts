import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindTranscriptViewport } from "./transcript-viewport";

let cleanup: (() => void) | undefined;

beforeEach(() => {
  cleanup = undefined;
});

afterEach(() => {
  cleanup?.();
  vi.unstubAllGlobals();
});

function mountViewport() {
  const root = document.createElement("div");
  const viewport = document.createElement("div");
  const content = document.createElement("div");
  const outside = document.createElement("p");
  content.textContent = "Transcript text";
  outside.textContent = "Unrelated text";
  viewport.append(content);
  root.append(viewport, outside);
  document.body.append(root);
  cleanup = () => root.remove();

  // jsdom has no layout or ResizeObserver deliveries.
  let height = 1000;
  let visible = 300;
  let notifyResize: (() => void) | undefined;
  Object.defineProperties(viewport, {
    clientHeight: { get: () => visible },
    scrollHeight: { get: () => height },
  });
  const setProperty = vi.spyOn(viewport.style, "setProperty");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        notifyResize = callback;
      }
      observe() {}
      disconnect() {
        notifyResize = undefined;
      }
    },
  );
  // Animation frames run only when a test steps them.
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  let now = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  /** Runs one animation frame; returns whether a callback ran. */
  const frame = () => {
    const due = [...frames.values()];
    frames.clear();
    now += 16;
    for (const callback of due) callback(now);
    return due.length > 0;
  };
  /** Runs frames until none is requested; returns how many ran. */
  const settle = () => {
    let count = 0;
    while (frame()) count++;
    return count;
  };
  const followingChanged = vi.fn();
  const binding = bindTranscriptViewport(viewport, content, followingChanged);
  const selection = document.getSelection()!;
  cleanup = () => {
    binding.disconnect();
    selection.removeAllRanges();
    root.remove();
  };

  return {
    viewport,
    content,
    outside,
    followingChanged,
    binding,
    setProperty,
    frame,
    settle,
    setVisible: (next: number) => {
      visible = next;
    },
    grow: (change = 150) => {
      height += change;
      notifyResize?.();
    },
    /** Changes the list height without a resize delivery. */
    setListHeight: (next: number) => {
      height = next;
      content.style.height = `${next}px`;
    },
    select: (node: HTMLElement | null) => {
      selection.removeAllRanges();
      if (node) selection.selectAllChildren(node);
      document.dispatchEvent(new Event("selectionchange"));
    },
  };
}

function pointer(target: EventTarget, type: string) {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true }));
}

describe("transcript viewport", () => {
  it("holds its position before selection and after release until the range clears", () => {
    const { viewport, content, outside, grow, select, settle } = mountViewport();
    expect(viewport.scrollTop).toBe(700);
    pointer(content, "pointerdown");
    grow();
    expect(viewport.scrollTop).toBe(700);
    select(content);
    pointer(outside, "pointerup");
    grow();
    expect(viewport.scrollTop).toBe(700);
    expect(document.getSelection()?.toString()).toBe("Transcript text");
    select(null);
    settle();
    expect(viewport.scrollTop).toBe(1000);
  });

  it("does not pull an off-tail reader back when content grows before scroll delivery", () => {
    const { viewport, content, grow, select, binding, followingChanged, settle } = mountViewport();
    select(content);
    viewport.scrollTop = 400;
    grow();
    expect(followingChanged).toHaveBeenLastCalledWith(false);
    select(null);
    expect(viewport.scrollTop).toBe(400);
    binding.scrollToLatest();
    expect(followingChanged).toHaveBeenLastCalledWith(true);
    expect(viewport.scrollTop).toBe(850);
    grow();
    settle();
    expect(viewport.scrollTop).toBe(1000);
  });

  it("recognizes repeated one-pixel scroll events beyond the bottom threshold", () => {
    const { viewport, grow, followingChanged } = mountViewport();
    for (let i = 0; i < 101; i++) {
      viewport.scrollTop--;
      viewport.dispatchEvent(new Event("scroll"));
    }
    expect(followingChanged.mock.calls).toEqual([[false]]);
    grow();
    expect(viewport.scrollTop).toBe(599);
  });

  it("preserves follow intent across virtualizer adjustments during selection", () => {
    const { viewport, content, grow, select, binding, followingChanged, settle } = mountViewport();
    select(content);
    grow(250);
    binding.adjustScroll(() => {
      viewport.scrollTop += 150;
    });
    grow();
    expect(viewport.scrollTop).toBe(850);
    expect(followingChanged).not.toHaveBeenCalled();
    select(null);
    settle();
    expect(viewport.scrollTop).toBe(1100);
  });

  it("does not resume from a layout clamp, but follows after the reader returns", () => {
    const { viewport, grow, followingChanged, settle } = mountViewport();
    const scroll = () => viewport.dispatchEvent(new Event("scroll"));
    viewport.scrollTop = 400;
    scroll();
    expect(followingChanged.mock.calls).toEqual([[false]]);
    viewport.scrollTop = 350;
    grow(-350);
    scroll();
    grow(300);
    expect(viewport.scrollTop).toBe(350);
    expect(followingChanged.mock.calls).toEqual([[false]]);
    viewport.scrollTop = 650;
    scroll();
    expect(followingChanged).toHaveBeenLastCalledWith(true);
    grow();
    settle();
    expect(viewport.scrollTop).toBe(800);
  });

  it("keeps following when the list shrinks and grows again before the clamp's scroll event", () => {
    const { viewport, binding, grow, setListHeight, followingChanged, settle } = mountViewport();
    // A settling reply: the list shrinks and layout clamps the offset to the
    // lower bottom. The page reads it after the commit, and the list grows
    // again before the scroll event arrives.
    setListHeight(820);
    viewport.scrollTop = 520;
    binding.contentChanged();
    setListHeight(1150);
    viewport.dispatchEvent(new Event("scroll"));
    expect(followingChanged).not.toHaveBeenCalled();
    grow(0);
    settle();
    expect(viewport.scrollTop).toBe(850);
  });

  it("stops following when the reader scrolls up, read after a commit or by the scroll event", () => {
    const { viewport, binding, grow, setListHeight, followingChanged, settle } = mountViewport();
    viewport.scrollTop = 300;
    binding.contentChanged();
    expect(followingChanged).toHaveBeenLastCalledWith(false);
    setListHeight(1150);
    viewport.dispatchEvent(new Event("scroll"));
    grow();
    settle();
    expect(viewport.scrollTop).toBe(300);
    expect(followingChanged.mock.calls).toEqual([[false]]);
  });

  it("resumes after pointer cancellation and ignores a range outside the transcript", () => {
    const { viewport, content, outside, grow, select, settle } = mountViewport();
    pointer(content, "pointerdown");
    grow();
    expect(viewport.scrollTop).toBe(700);
    select(outside);
    pointer(outside, "pointercancel");
    settle();
    expect(viewport.scrollTop).toBe(850);
    grow();
    settle();
    expect(viewport.scrollTop).toBe(1000);
  });

  it("stops following after a reveal, so later output does not pull the view back", () => {
    const { viewport, grow, binding, followingChanged, settle } = mountViewport();
    expect(viewport.scrollTop).toBe(700);
    binding.reveal(() => {
      viewport.scrollTop = 120;
    });
    expect(followingChanged).toHaveBeenLastCalledWith(false);
    grow();
    settle();
    expect(viewport.scrollTop).toBe(120);
    binding.scrollToLatest();
    expect(viewport.scrollTop).toBe(850);
  });

  it("publishes the visible height as --transcript-height only when it changes", () => {
    const { viewport, binding, grow, setVisible, setProperty } = mountViewport();
    const published = () => viewport.style.getPropertyValue("--transcript-height");
    expect(published()).toBe("300px");
    // Streamed content resizes the observed content, not the viewport.
    grow();
    grow();
    expect(setProperty).toHaveBeenCalledTimes(1);
    setVisible(420);
    grow(0);
    expect(published()).toBe("420px");
    // A zoom-only change that the observer does not report.
    setVisible(500);
    binding.remeasure();
    expect(published()).toBe("500px");
    binding.remeasure();
    expect(setProperty).toHaveBeenCalledTimes(3);
  });
  it("glides to new output over several frames, one write per frame", () => {
    const { viewport, grow, frame, settle } = mountViewport();
    const writes: number[] = [];
    let top = viewport.scrollTop;
    Object.defineProperty(viewport, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = value;
        writes.push(value);
      },
    });
    // Three lines arrive before the next frame: one write follows them.
    grow(28);
    grow(28);
    grow(28);
    expect(writes).toEqual([]);
    frame();
    expect(writes).toHaveLength(1);
    expect(top).toBeGreaterThan(700);
    expect(top).toBeLessThan(784);
    expect(settle()).toBeGreaterThan(1);
    expect(top).toBe(784);
    // Each step moves forward and none overshoots.
    expect(writes).toEqual([...writes].sort((a, b) => a - b));
    expect(Math.max(...writes)).toBe(784);
  });

  it("closes a gap taller than the viewport, or any gap with reduced motion, at once", () => {
    const { viewport, grow, frame, settle } = mountViewport();
    grow(400);
    frame();
    expect(viewport.scrollTop).toBe(1100);
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
    }));
    grow(28);
    expect(settle()).toBe(1);
    expect(viewport.scrollTop).toBe(1128);
  });

  it("stops the glide when the reader scrolls up during it", () => {
    const { viewport, grow, frame, settle, followingChanged } = mountViewport();
    grow(200);
    frame();
    const during = viewport.scrollTop;
    expect(during).toBeLessThan(900);
    viewport.scrollTop = 300;
    viewport.dispatchEvent(new Event("scroll"));
    expect(followingChanged).toHaveBeenLastCalledWith(false);
    settle();
    grow();
    settle();
    expect(viewport.scrollTop).toBe(300);
  });

  it("stops the glide when the reader scrolls up before its next frame", () => {
    const { viewport, grow, frame, settle, followingChanged } = mountViewport();
    grow(200);
    frame();
    // The scroll event has not been delivered when the frame runs.
    viewport.scrollTop = 300;
    settle();
    expect(followingChanged).toHaveBeenLastCalledWith(false);
    expect(viewport.scrollTop).toBe(300);
  });
});
