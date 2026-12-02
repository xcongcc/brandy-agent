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
    setVisible: (next: number) => {
      visible = next;
    },
    grow: (change = 150) => {
      height += change;
      notifyResize?.();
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
    const { viewport, content, outside, grow, select } = mountViewport();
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
    expect(viewport.scrollTop).toBe(1000);
  });

  it("does not pull an off-tail reader back when content grows before scroll delivery", () => {
    const { viewport, content, grow, select, binding, followingChanged } = mountViewport();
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
    const { viewport, content, grow, select, binding, followingChanged } = mountViewport();
    select(content);
    grow(250);
    binding.adjustScroll(() => {
      viewport.scrollTop += 150;
    });
    grow();
    expect(viewport.scrollTop).toBe(850);
    expect(followingChanged).not.toHaveBeenCalled();
    select(null);
    expect(viewport.scrollTop).toBe(1100);
  });

  it("does not resume from a layout clamp, but follows after the reader returns", () => {
    const { viewport, grow, followingChanged } = mountViewport();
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
    expect(viewport.scrollTop).toBe(800);
  });

  it("resumes after pointer cancellation and ignores a range outside the transcript", () => {
    const { viewport, content, outside, grow, select } = mountViewport();
    pointer(content, "pointerdown");
    grow();
    expect(viewport.scrollTop).toBe(700);
    select(outside);
    pointer(outside, "pointercancel");
    expect(viewport.scrollTop).toBe(850);
    grow();
    expect(viewport.scrollTop).toBe(1000);
  });

  it("stops following after a reveal, so later output does not pull the view back", () => {
    const { viewport, grow, binding, followingChanged } = mountViewport();
    expect(viewport.scrollTop).toBe(700);
    binding.reveal(() => {
      viewport.scrollTop = 120;
    });
    expect(followingChanged).toHaveBeenLastCalledWith(false);
    grow();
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
});
