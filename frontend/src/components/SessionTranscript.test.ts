import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import type { ChatItem } from "../lib/transcript";
import type { ChatSession } from "../store/chat";
import { SessionTranscript, UserMessage } from "./SessionTranscript";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("../lib/toast", () => ({ toast }));

let root: Root | null = null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  toast.success.mockReset();
  toast.error.mockReset();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
  setLocale("en");
});

async function renderUser(text: string) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      createElement(UserMessage, { item: { kind: "user", id: "u1", text, images: [] } }),
    ),
  );
  return container;
}

function stubClipboard(writeText: (text: string) => Promise<void>) {
  const spy = vi.fn(writeText);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: spy } });
  return spy;
}

describe("UserMessage copy", () => {
  it("copies the message text and confirms it", async () => {
    const writeText = stubClipboard(async () => {});
    const container = await renderUser("hello\nworld");
    const button = [...container.querySelectorAll("button")].find((b) => b.textContent === "Copy");
    await act(async () => button!.click());
    expect(writeText).toHaveBeenCalledWith("hello\nworld");
    expect(toast.success).toHaveBeenCalledWith("Message copied");
  });

  it("shows an error toast when the clipboard refuses", async () => {
    stubClipboard(async () => {
      throw new Error("denied");
    });
    const container = await renderUser("hello");
    const button = [...container.querySelectorAll("button")].find((b) => b.textContent === "Copy");
    await act(async () => button!.click());
    expect(toast.error).toHaveBeenCalledWith("Could not copy");
  });

  it("shows the error toast in Chinese", async () => {
    setLocale("zh");
    stubClipboard(async () => {
      throw new Error("denied");
    });
    const container = await renderUser("你好");
    const button = [...container.querySelectorAll("button")].find((b) => b.textContent === "复制");
    await act(async () => button!.click());
    expect(toast.error).toHaveBeenCalledWith("无法复制");
  });
});

describe("find in chat", () => {
  const ROW = 120;
  const VIEW = 600;
  const patched: [object, string, PropertyDescriptor | undefined][] = [];

  function patch(target: object, key: string, descriptor: PropertyDescriptor) {
    patched.push([target, key, Object.getOwnPropertyDescriptor(target, key)]);
    Object.defineProperty(target, key, { configurable: true, ...descriptor });
  }

  beforeEach(() => {
    // jsdom has no layout: give the scroller and rows sizes and let scrollTo
    // move the scroller, so the virtualizer renders a window of the rows.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    patch(HTMLElement.prototype, "clientHeight", {
      get(this: HTMLElement) {
        return this.classList.contains("overflow-y-auto") ? VIEW : 0;
      },
    });
    patch(HTMLElement.prototype, "scrollHeight", {
      get(this: HTMLElement) {
        const content = this.firstElementChild as HTMLElement | null;
        return Math.max(VIEW, Number.parseFloat(content?.style.height ?? "") || 0);
      },
    });
    patch(HTMLElement.prototype, "offsetHeight", {
      get(this: HTMLElement) {
        return this.hasAttribute("data-index") ? ROW : 0;
      },
    });
    patch(HTMLElement.prototype, "scrollTo", {
      value(this: HTMLElement, options: ScrollToOptions) {
        this.scrollTop = options.top ?? this.scrollTop;
        // Browsers deliver scroll events after the write, not inside it.
        queueMicrotask(() => this.dispatchEvent(new Event("scroll")));
      },
    });
    patch(Range.prototype, "getBoundingClientRect", { value: () => new DOMRect() });
    // A registry like CSS.highlights, which jsdom does not have.
    vi.stubGlobal("CSS", { highlights: new Map<string, { ranges: Range[] }>() });
    vi.stubGlobal(
      "Highlight",
      class {
        ranges: Range[];
        constructor(...ranges: Range[]) {
          this.ranges = ranges;
        }
      },
    );
  });

  afterEach(() => {
    for (const [target, key, descriptor] of patched.reverse()) {
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else Reflect.deleteProperty(target, key);
    }
    patched.length = 0;
  });

  const session = { status: "ready", truncated: false } as unknown as ChatSession;

  function transcript(count: number, texts: Record<number, string>): ChatItem[] {
    return Array.from({ length: count }, (_, i) => ({
      kind: "user" as const,
      id: `u${i}`,
      text: texts[i] ?? `message ${i}`,
      images: [],
    }));
  }

  async function renderTranscript(items: ChatItem[], findSignal: number) {
    const container = document.createElement("div");
    document.body.append(container);
    root ??= createRoot(container);
    await act(async () =>
      root!.render(createElement(SessionTranscript, { session, items, findSignal })),
    );
    return document.body;
  }

  const input = () => document.querySelector<HTMLInputElement>('input[aria-label="Find in chat"]');
  const status = () => document.querySelector('[data-slot="find-count"]')?.textContent;
  const announced = () => document.querySelector('[data-slot="find-announcement"]')?.textContent;
  const row = (index: number) => document.querySelector(`[data-index="${index}"]`);
  const current = () => document.querySelector("[data-find-current]")?.getAttribute("data-index");
  const highlighted = (name: string) =>
    (CSS.highlights as unknown as Map<string, { ranges: Range[] }>)
      .get(name)
      ?.ranges.map((range) => range.toString()) ?? [];

  async function type(value: string, field = input()!) {
    await act(async () => {
      field.setRangeText(value, 0, field.value.length, "end");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  async function press(key: string, init: KeyboardEventInit & { keyCode?: number } = {}) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    await act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(event);
    });
    return event;
  }

  it("finds a row outside the rendered window and steps through the results", async () => {
    const items = transcript(300, { 10: "A Needle early", 250: "the needle late" });
    await renderTranscript(items, 0);
    expect(row(250)).toBeNull();
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();

    await renderTranscript(items, 1);
    expect(document.activeElement).toBe(input());

    await type("NEEDLE");
    expect(status()).toBe("1 of 2");
    expect(current()).toBe("10");
    expect(highlighted("transcript-find")).toEqual(["Needle"]);

    await press("Enter");
    expect(row(250)).not.toBeNull();
    expect(current()).toBe("250");
    expect(status()).toBe("2 of 2");
    expect(highlighted("transcript-find-current")).toEqual(["needle"]);

    await press("Enter");
    expect(current()).toBe("10");
    await press("Enter", { shiftKey: true });
    expect(current()).toBe("250");

    const esc = await press("Escape");
    expect(esc.defaultPrevented).toBe(true);
    expect(input()).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(highlighted("transcript-find")).toEqual([]);
  });

  it("announces the result after a step and once typing pauses, not per keystroke", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const items = transcript(40, { 2: "cache one", 30: "cache two" });
      await renderTranscript(items, 0);
      await renderTranscript(items, 1);
      const live = document.querySelector('[data-slot="find-announcement"]');
      expect(live?.getAttribute("aria-live")).toBe("polite");
      expect(document.querySelector('[data-slot="find-count"]')?.getAttribute("role")).toBeNull();
      await type("cac");
      await type("cache");
      expect(status()).toBe("1 of 2");
      expect(announced()).toBe("");
      await act(async () => vi.advanceTimersByTime(600));
      expect(announced()).toBe("1 of 2");
      await press("Enter");
      expect(announced()).toBe("2 of 2");
      await act(async () =>
        document.querySelector<HTMLButtonElement>('[aria-label="Previous match"]')!.click(),
      );
      expect(announced()).toBe("1 of 2");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not step on an IME Enter", async () => {
    const items = transcript(40, { 2: "cache one", 30: "cache two" });
    await renderTranscript(items, 0);
    await renderTranscript(items, 1);
    await type("cache");
    expect(status()).toBe("1 of 2");
    await press("Enter", { keyCode: 229 });
    await press("Enter", { isComposing: true });
    expect(status()).toBe("1 of 2");
    expect(current()).toBe("2");
    // Esc that ends a composition keeps the bar open.
    const esc = await press("Escape", { isComposing: true });
    expect(input()).not.toBeNull();
    expect(esc.defaultPrevented).toBe(false);
  });

  it("keeps the current result and the scroll position while the chat streams", async () => {
    const items = transcript(300, { 10: "needle", 250: "needle" });
    await renderTranscript(items, 0);
    await renderTranscript(items, 1);
    await type("needle");
    await press("Enter");
    const scroller = document.querySelector<HTMLElement>(".overflow-y-auto")!;
    const top = scroller.scrollTop;
    expect(current()).toBe("250");

    const grown = [
      ...items,
      { kind: "user" as const, id: "u300", text: "another needle", images: [] },
    ];
    await renderTranscript(grown, 1);
    expect(status()).toBe("2 of 3");
    expect(current()).toBe("250");
    expect(scroller.scrollTop).toBe(top);
  });

  it("paints matches without changing the rendered message", async () => {
    const items = transcript(5, { 1: "find the needle here" });
    await renderTranscript(items, 0);
    const bubble = row(1)!.querySelector('[data-slot="bubble-content"]')!;
    const before = bubble.innerHTML;
    await renderTranscript(items, 1);
    await type("needle");
    expect(highlighted("transcript-find")).toEqual(["needle"]);
    expect(bubble.innerHTML).toBe(before);
  });

  it("shows the counter and controls in Chinese", async () => {
    setLocale("zh");
    const items = transcript(5, { 1: "缓存失效", 3: "缓存命中" });
    await renderTranscript(items, 0);
    await renderTranscript(items, 1);
    const field = document.querySelector<HTMLInputElement>('input[aria-label="在对话中查找"]');
    expect(field).not.toBeNull();
    await type("缓存", field!);
    expect(status()).toBe("第 1 条，共 2 条");
    expect(document.querySelector('[aria-label="下一个结果"]')).not.toBeNull();
    await type("没有", field!);
    expect(status()).toBe("无结果");
  });
});
