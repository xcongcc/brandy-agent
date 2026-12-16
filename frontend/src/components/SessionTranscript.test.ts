import { getAllByRole, getByRole } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { messageTime } from "../lib/format";
import { setLocale } from "../lib/i18n";
import type { ChatItem } from "../lib/transcript";
import type { ChatSession } from "../store/chat";
import { SessionTranscript, UserMessage, type ReplyJumpRequest } from "./SessionTranscript";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("../lib/toast", () => ({ toast }));

// Counts assistant row renders by id. User rows are counted through
// messageTime, which only UserMessage calls once AssistantMessage is mocked.
const renders = vi.hoisted(() => ({ assistant: new Map<string, number>(), time: { count: 0 } }));

vi.mock("./AssistantMessage", () => ({
  AssistantMessage: ({ item }: { item: { id: string } }) => {
    renders.assistant.set(item.id, (renders.assistant.get(item.id) ?? 0) + 1);
    return null;
  },
  ToolCardBoundary: () => null,
}));

vi.mock("../lib/format", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/format")>();
  return {
    ...real,
    messageTime: (iso?: string) => {
      renders.time.count++;
      return real.messageTime(iso);
    },
  };
});

// Counts searches; the wrapper runs the real search, so find tests keep
// their behavior.
const searches = vi.hoisted(() => ({ count: 0 }));

vi.mock("../lib/transcript-search", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/transcript-search")>();
  return {
    ...real,
    findInTranscript: (...args: Parameters<typeof real.findInTranscript>) => {
      searches.count++;
      return real.findInTranscript(...args);
    },
  };
});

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

const ROW = 120;
const VIEW = 600;
const patched: [object, string, PropertyDescriptor | undefined][] = [];

function patch(target: object, key: string, descriptor: PropertyDescriptor) {
  patched.push([target, key, Object.getOwnPropertyDescriptor(target, key)]);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
}

function stubLayout() {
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
      clear() {
        this.ranges = [];
      }
    },
  );
}

function restoreLayout() {
  for (const [target, key, descriptor] of patched.reverse()) {
    if (descriptor) Object.defineProperty(target, key, descriptor);
    else Reflect.deleteProperty(target, key);
  }
  patched.length = 0;
}

describe("find in chat", () => {
  beforeEach(stubLayout);
  afterEach(restoreLayout);

  const session = { status: "ready" } as unknown as ChatSession;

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

  it.each(["absent", "empty", "close"])("empties the registered ranges on %s", async (action) => {
    const items = transcript(5, { 1: "synthetic needle" });
    await renderTranscript(items, 0);
    await renderTranscript(items, 1);
    await type("needle");
    const registry = CSS.highlights as unknown as Map<string, { ranges: Range[] }>;
    const names = ["transcript-find", "transcript-find-current"];
    const sets = names.map((name) => registry.get(name)!);
    expect(sets.map((set) => set.ranges.length)).toEqual([1, 1]);

    if (action === "close") await press("Escape");
    else await type(action === "absent" ? "missing" : "");
    expect(sets.map((set) => set.ranges.length)).toEqual([0, 0]);
    expect(names.map((name) => registry.has(name))).toEqual([false, false]);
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

  it("searches once per keystroke on a long transcript", async () => {
    const items = transcript(2000, { 5: "answer", 1500: "another answer" });
    await renderTranscript(items, 0);
    await renderTranscript(items, 1);
    searches.count = 0;
    await type("a");
    await type("an");
    await type("ans");
    expect(status()).toBe("1 of 2");
    expect(searches.count).toBe(3);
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

describe("transcript rows", () => {
  beforeEach(() => {
    stubLayout();
    renders.assistant.clear();
    renders.time.count = 0;
  });
  afterEach(restoreLayout);

  const session = { status: "ready" } as unknown as ChatSession;
  const user: ChatItem = {
    kind: "user",
    id: "u1",
    text: "Run it",
    images: [],
    timestamp: "2026-01-01T09:30:00Z",
  };
  const assistant = (id: string, text: string): ChatItem => ({
    kind: "assistant",
    id,
    blocks: [{ kind: "text", text }],
  });
  const compaction: ChatItem = { kind: "compaction", id: "c1", summary: "Earlier work" };
  const notification: ChatItem = {
    kind: "notification",
    id: "n1",
    name: "build",
    status: "completed",
  };
  const onFork = () => {};

  async function renderRows(items: ChatItem[]) {
    if (!root) {
      const container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
    }
    await act(async () =>
      root!.render(createElement(SessionTranscript, { session, items, onFork })),
    );
  }

  it("renders again only the rows whose object changed", async () => {
    const settled = assistant("a1", "Settled");
    await renderRows([user, settled, assistant("a2", "Partial")]);
    expect(renders.assistant.get("a1")).toBe(1);
    expect(renders.assistant.get("a2")).toBe(1);
    expect(renders.time.count).toBe(1);

    // A new array that keeps the settled rows and replaces a2.
    await renderRows([user, settled, assistant("a2", "Partial and more")]);
    expect(renders.assistant.get("a1")).toBe(1);
    expect(renders.assistant.get("a2")).toBe(2);
    expect(renders.time.count).toBe(1);
  });

  it("renders settled rows again in the new language", async () => {
    const items = [user, assistant("a1", "Settled"), compaction, notification];
    await renderRows(items);
    expect(document.body.textContent).toContain("Context compacted");
    expect(document.body.textContent).toContain("Background task");
    expect(renders.time.count).toBe(1);

    await act(async () => setLocale("zh"));
    expect(document.body.textContent).toContain("上下文已压缩");
    expect(document.body.textContent).toContain("后台任务");
    expect(document.body.textContent).not.toContain("Context compacted");
    expect(renders.assistant.get("a1")).toBe(2);
    // The user row renders again, so its footer time uses the new language.
    expect(renders.time.count).toBe(2);
  });
});

describe("long transcript", () => {
  beforeEach(stubLayout);
  afterEach(restoreLayout);

  // Mirrors the overscan passed to useVirtualizer in SessionTranscript.
  const OVERSCAN = 8;
  const session = { status: "ready" } as unknown as ChatSession;

  async function mountedRows(count: number) {
    const items: ChatItem[] = Array.from({ length: count }, (_, i) => ({
      kind: "assistant",
      id: `a${i}`,
      blocks: [{ kind: "text", text: `Answer ${i}` }],
    }));
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(createElement(SessionTranscript, { session, items })));
    const mounted = document.querySelectorAll("[data-index]").length;
    await act(async () => root!.unmount());
    root = null;
    container.remove();
    return mounted;
  }

  it("mounts the same bounded window for 200 and 2,000 rows", async () => {
    const small = await mountedRows(200);
    const large = await mountedRows(2000);
    expect(large).toBe(small);
    expect(large).toBeGreaterThan(0);
    expect(large).toBeLessThanOrEqual(Math.ceil(VIEW / ROW) + 2 * OVERSCAN);
  });
});

describe("transcript semantics", () => {
  beforeEach(stubLayout);
  afterEach(restoreLayout);

  const session = { status: "ready" } as unknown as ChatSession;
  const users = (count: number): ChatItem[] =>
    Array.from({ length: count }, (_, i) => ({
      kind: "user" as const,
      id: `u${i}`,
      text: `message ${i}`,
      images: [],
      timestamp: "2026-01-01T09:30:00Z",
    }));

  async function renderTranscript(items: ChatItem[]) {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () =>
      root!.render(createElement(SessionTranscript, { session, items, onFork: () => {} })),
    );
    return container;
  }

  it("labels each message with its author and time, and names its actions", async () => {
    const time = messageTime("2026-01-01T09:30:00Z");
    const container = await renderTranscript(users(1));
    const article = getByRole(container, "article", { name: `You, ${time}` });
    const heading = getByRole(article, "heading", { level: 2, name: `You, ${time}` });
    expect(heading.className.split(" ")).toEqual(
      expect.arrayContaining(["sr-only", "select-none"]),
    );
    expect(getByRole(article, "button", { name: "Copy message" }).textContent).toBe("Copy");
    expect(getByRole(article, "button", { name: "Fork from here" })).toBeDefined();
    await act(async () => setLocale("zh"));
    expect(
      getByRole(container, "article", { name: `你，${messageTime("2026-01-01T09:30:00Z")}` }),
    ).toBeDefined();
    expect(getByRole(container, "button", { name: "复制消息" })).toBeDefined();
    // The app root renders the transcript again in the new language.
    await act(async () =>
      root!.render(
        createElement(SessionTranscript, { session, items: users(1), onFork: () => {} }),
      ),
    );
    expect(getByRole(container, "region", { name: "消息" })).toBeDefined();
  });

  it("notes events lost before the chat started, with and without messages", async () => {
    const lossy = { ...session, droppedEarlyEvents: 3 } as ChatSession;
    const note =
      "Some updates from pi were lost while this chat started, so what is shown may be incomplete.";
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    for (const items of [[], users(1)]) {
      await act(async () =>
        root!.render(createElement(SessionTranscript, { session: lossy, items, onFork: () => {} })),
      );
      expect(container.textContent).toContain(note);
    }
    await act(async () => setLocale("zh"));
    await act(async () =>
      root!.render(
        createElement(SessionTranscript, { session: lossy, items: users(1), onFork: () => {} }),
      ),
    );
    expect(container.textContent).toContain("此对话启动时丢失了部分来自 pi 的更新");
    await act(async () =>
      root!.render(
        createElement(SessionTranscript, { session, items: users(1), onFork: () => {} }),
      ),
    );
    expect(container.textContent).not.toContain("此对话启动时丢失");
  });

  it("makes the history a named region the keyboard can focus and scroll", async () => {
    const user = userEvent.setup();
    const before = document.createElement("button");
    document.body.append(before);
    const container = await renderTranscript(users(3));
    const scroller = getByRole(container, "region", { name: "Messages" });
    expect(scroller.className).toContain("overflow-y-auto");
    before.focus();
    await user.tab();
    expect(document.activeElement).toBe(scroller);
    // Tab then enters the rendered messages.
    await user.tab();
    expect(document.activeElement).toBe(
      getAllByRole(container, "button", { name: "Copy message" })[0],
    );
  });

  it("keeps a focused message mounted when it scrolls out of the window", async () => {
    const items = users(300);
    const container = await renderTranscript(items);
    const scroller = getByRole(container, "region", { name: "Messages" });
    // The transcript opens following the latest message.
    const last = container.querySelector<HTMLElement>('[data-index="299"]')!;
    expect(last).not.toBeNull();
    const copy = getByRole(last, "button", { name: "Copy message" });
    await act(async () => copy.focus());
    const bound = Math.ceil(VIEW / ROW) + 2 * 8;

    await act(async () => scroller.scrollTo({ top: 0 }));
    await act(async () => {});
    expect(container.querySelector('[data-index="0"]')).not.toBeNull();
    expect(copy.isConnected).toBe(true);
    expect(document.activeElement).toBe(copy);
    // The window plus the one kept row.
    expect(container.querySelectorAll("[data-index]").length).toBeLessThanOrEqual(bound + 1);

    // Once focus leaves the transcript, the next scroll lets the row go.
    await act(async () => copy.blur());
    await act(async () => scroller.scrollTo({ top: ROW }));
    await act(async () => {});
    expect(container.querySelector('[data-index="299"]')).toBeNull();
    expect(container.querySelectorAll("[data-index]").length).toBeLessThanOrEqual(bound);
  });
});

describe("focused row after the list shifts", () => {
  beforeEach(stubLayout);
  afterEach(restoreLayout);

  const session = { status: "ready" } as unknown as ChatSession;

  it("keeps the focused message when an earlier row is removed", async () => {
    const items: ChatItem[] = Array.from({ length: 300 }, (_, i) => ({
      kind: "user" as const,
      id: `u${i}`,
      text: `message ${i}`,
      images: [],
    }));
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const draw = (list: ChatItem[]) =>
      act(async () => root!.render(createElement(SessionTranscript, { session, items: list })));
    await draw(items);
    const scroller = getByRole(container, "region", { name: "Messages" });
    const copy = getByRole(container.querySelector<HTMLElement>('[data-index="299"]')!, "button", {
      name: "Copy message",
    });
    await act(async () => copy.focus());

    // A standalone result row folded into its call: the rows after it shift by one.
    await draw(items.slice(1));
    await act(async () => scroller.scrollTo({ top: 0 }));
    await act(async () => {});
    expect(copy.isConnected).toBe(true);
    expect(document.activeElement).toBe(copy);
    expect(copy.closest("[data-index]")?.getAttribute("data-index")).toBe("298");
  });
});

// History loads tail-first in pages (ADR-031).
describe("earlier pages", () => {
  beforeEach(stubLayout);
  afterEach(restoreLayout);

  const earlier = { before: "u0", offset: 100, header: "h" };
  const rows = (from: number, to: number): ChatItem[] =>
    Array.from({ length: to - from }, (_, i) => ({
      kind: "user" as const,
      id: `u${from + i}`,
      text: `message ${from + i}`,
      images: [],
    }));

  async function draw(
    items: ChatItem[],
    session: Partial<ChatSession>,
    onLoadEarlier: () => void,
    findSignal = 0,
  ) {
    if (!root) {
      const container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
    }
    await act(async () =>
      root!.render(
        createElement(SessionTranscript, {
          session: { status: "ready", ...session } as ChatSession,
          items,
          onLoadEarlier,
          findSignal,
        }),
      ),
    );
    return getByRole(document.body, "region", { name: "Messages" });
  }

  async function scroll(scroller: HTMLElement, top: number) {
    await act(async () => {
      scroller.scrollTop = top;
      scroller.dispatchEvent(new Event("scroll"));
    });
    await act(async () => {});
  }

  const bottom = (scroller: HTMLElement) => scroller.scrollHeight - scroller.clientHeight;
  const rowTop = (id: string, scroller: HTMLElement) => {
    const row = [...document.querySelectorAll<HTMLElement>("[data-index]")].find((el) =>
      el.textContent?.includes(`message ${id.slice(1)}`),
    );
    return Number.parseFloat(row!.style.transform.replace("translateY(", "")) - scroller.scrollTop;
  };

  it("loads from the top only after the first scroll to the latest message", async () => {
    const onLoadEarlier = vi.fn();
    // The first render shows the top rows before the scroll to the latest.
    const scroller = await draw(rows(100, 400), { earlier }, onLoadEarlier);
    expect(onLoadEarlier).not.toHaveBeenCalled();

    await scroll(scroller, bottom(scroller));
    await scroll(scroller, ROW * 3);
    expect(onLoadEarlier).not.toHaveBeenCalled();
    await scroll(scroller, 0);
    expect(onLoadEarlier).toHaveBeenCalledOnce();

    // Without an earlier page, reaching the top loads nothing.
    await draw(rows(100, 400), {}, onLoadEarlier);
    await scroll(scroller, bottom(scroller));
    await scroll(scroller, 0);
    expect(onLoadEarlier).toHaveBeenCalledOnce();
  });

  it("keeps the shown rows in place and the window bounded when a page is prepended", async () => {
    const onLoadEarlier = vi.fn();
    const scroller = await draw(rows(100, 400), { earlier }, onLoadEarlier);
    await scroll(scroller, ROW * 20);
    const before = rowTop("u125", scroller);

    await draw(rows(50, 400), { earlier }, onLoadEarlier);
    await act(async () => {});
    expect(rowTop("u125", scroller)).toBe(before);
    // The window, a row cut at each edge, and the overscan.
    const bound = Math.ceil(VIEW / ROW) + 1 + 2 * 8;
    expect(document.querySelectorAll("[data-index]").length).toBeLessThanOrEqual(bound);

    // The root page also removes the Load earlier row above the rows.
    await draw(rows(0, 400), {}, onLoadEarlier);
    await act(async () => {});
    expect(rowTop("u125", scroller)).toBe(before);
  });

  // Rows whose height differs from the 120 px estimate, as Markdown and tool
  // output do: a prepended page is placed by estimates until its rows render
  // (#322). A row without a number (the live reply) is 90 px.
  const heightOf = (row: HTMLElement) => {
    const n = Number(/message (\d+)/.exec(row.textContent ?? "")?.[1] ?? 1.5);
    return 60 + (n % 4) * 35;
  };
  function stubRowHeights() {
    patch(HTMLElement.prototype, "offsetHeight", {
      get(this: HTMLElement) {
        return this.hasAttribute("data-index") ? heightOf(this) : 0;
      },
    });
  }
  /** The first row in view and its offset from the top of the view. */
  const viewTop = (scroller: HTMLElement) => {
    const [first] = [...document.querySelectorAll<HTMLElement>("[data-index]")]
      .map((row) => {
        const top =
          Number.parseFloat(row.style.transform.replace("translateY(", "")) - scroller.scrollTop;
        return { text: row.textContent, top, bottom: top + heightOf(row) };
      })
      .filter((row) => row.bottom > 0)
      .sort((a, b) => a.top - b.top);
    return { text: first!.text, top: first!.top };
  };

  it("keeps the row at the top in place when the prepended rows differ from the estimate", async () => {
    stubRowHeights();
    const onLoadEarlier = vi.fn();
    const scroller = await draw(rows(100, 400), { earlier }, onLoadEarlier);
    await scroll(scroller, bottom(scroller));

    // Near the top, the new rows render above the view in the same frame.
    await scroll(scroller, 400);
    const nearTop = viewTop(scroller);
    expect(nearTop.text).toContain("message 103");
    await draw(rows(60, 400), { earlier }, onLoadEarlier);
    await act(async () => {});
    expect(viewTop(scroller)).toEqual(nearTop);

    // In the middle of the loaded rows.
    await scroll(scroller, scroller.scrollTop + 2000);
    const middle = viewTop(scroller);
    await draw(rows(20, 400), { earlier }, onLoadEarlier);
    await act(async () => {});
    expect(viewTop(scroller)).toEqual(middle);

    // A prepended page that reaches the top does not load the next one by itself.
    expect(onLoadEarlier).not.toHaveBeenCalled();
    // The list height and the row positions never transition, so the
    // reduced-motion rule cannot apply them a frame late (P-111).
    expect(scroller.firstElementChild!.classList).toContain("transition-none");
    for (const row of document.querySelectorAll("[data-index]")) {
      expect(row.classList).toContain("transition-none");
    }
  });

  it("keeps the row at the top in place while a reply streams and when the old first row folds", async () => {
    stubRowHeights();
    const live = (text: string): ChatItem =>
      ({
        kind: "assistant",
        id: "live",
        blocks: [{ type: "text", text }],
        live: true,
      }) as unknown as ChatItem;
    const onLoadEarlier = vi.fn();
    const scroller = await draw([...rows(100, 400), live("a")], { earlier }, onLoadEarlier);
    await scroll(scroller, bottom(scroller));
    await scroll(scroller, 500);
    const before = viewTop(scroller);

    // The old first row is a result that the earlier page folds into its call.
    await draw([...rows(60, 100), ...rows(101, 400), live("ab")], { earlier }, onLoadEarlier);
    await act(async () => {});
    expect(viewTop(scroller)).toEqual(before);
    expect(document.querySelector('[aria-label="Scroll to latest"]')).not.toBeNull();
  });

  it("stays at the latest output when a page is prepended while following it", async () => {
    stubRowHeights();
    const onLoadEarlier = vi.fn();
    const scroller = await draw(rows(100, 400), { earlier }, onLoadEarlier);
    await scroll(scroller, bottom(scroller));
    await draw(rows(60, 400), { earlier }, onLoadEarlier);
    await act(async () => {});
    expect(bottom(scroller) - scroller.scrollTop).toBe(0);
    expect(document.querySelector('[aria-label="Scroll to latest"]')).toBeNull();
  });

  it("moves focus to the first new row when the Load earlier button leaves", async () => {
    const onLoadEarlier = vi.fn();
    await draw(rows(100, 110), { earlier }, onLoadEarlier);
    const button = getByRole(document.body, "button", { name: "Load earlier messages" });
    await act(async () => button.focus());
    await act(async () => button.click());
    expect(onLoadEarlier).toHaveBeenCalledOnce();

    await draw(rows(100, 110), { earlier, loadingEarlier: true }, onLoadEarlier);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");

    await draw(rows(90, 110), {}, onLoadEarlier);
    expect(button.isConnected).toBe(false);
    expect(document.activeElement?.getAttribute("data-index")).toBe("0");
    expect(document.activeElement?.textContent).toContain("message 90");
  });

  it("tells find in chat that earlier messages are not loaded", async () => {
    const onLoadEarlier = vi.fn();
    await draw(rows(100, 110), { earlier }, onLoadEarlier, 0);
    await draw(rows(100, 110), { earlier }, onLoadEarlier, 1);
    const notice = document.querySelector<HTMLElement>('[data-slot="earlier-notice"]');
    expect(notice?.textContent).toContain("Earlier messages are not loaded.");
    await act(async () => getByRole(notice!, "button", { name: "Load earlier" }).click());
    expect(onLoadEarlier).toHaveBeenCalledOnce();

    await draw(rows(0, 110), {}, onLoadEarlier, 1);
    expect(document.querySelector('[data-slot="earlier-notice"]')).toBeNull();
  });
});

describe("reply jump", () => {
  beforeEach(stubLayout);
  afterEach(restoreLayout);

  const session = { status: "ready" } as unknown as ChatSession;
  // `turns` × (user message, reply): replies at the odd rows, 120 px apart.
  const turns = (count: number): ChatItem[] =>
    Array.from({ length: count }, (_, i) => [
      { kind: "user" as const, id: `u${i}`, text: `question ${i}`, images: [] },
      { kind: "assistant" as const, id: `a${i}`, blocks: [] },
    ]).flat();

  async function draw(
    items: ChatItem[],
    replyJump: ReplyJumpRequest | null,
    onAnnounce: (text: string) => void,
  ) {
    if (!root) {
      const container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
    }
    await act(async () =>
      root!.render(createElement(SessionTranscript, { session, items, replyJump, onAnnounce })),
    );
    await act(async () => {});
    return getByRole(document.body, "region", { name: "Messages" });
  }

  const latest = () => document.querySelector('[aria-label="Scroll to latest"]');
  const topRow = (scroller: HTMLElement) =>
    [...document.querySelectorAll<HTMLElement>("[data-index]")].find(
      (row) =>
        Number.parseFloat(row.style.transform.replace("translateY(", "")) === scroller.scrollTop,
    )?.dataset.index;

  it("moves between replies, leaves follow mode, and follows again past the last reply", async () => {
    const items = turns(100);
    const onAnnounce = vi.fn();
    const scroller = await draw(items, null, onAnnounce);
    const bottom = scroller.scrollHeight - scroller.clientHeight;
    expect(scroller.scrollTop).toBe(bottom);
    expect(latest()).toBeNull();

    // The last two replies are already in view at the bottom.
    await draw(items, { direction: -1 }, onAnnounce);
    expect(topRow(scroller)).toBe("195");
    expect(onAnnounce).toHaveBeenLastCalledWith("Reply 98 of 100");
    expect(latest()).not.toBeNull();

    await draw(items, { direction: -1 }, onAnnounce);
    expect(topRow(scroller)).toBe("193");
    expect(onAnnounce).toHaveBeenLastCalledWith("Reply 97 of 100");

    await draw(items, { direction: 1 }, onAnnounce);
    expect(topRow(scroller)).toBe("195");

    // Reply 99 cannot reach the top: the jump returns to the latest output.
    await draw(items, { direction: 1 }, onAnnounce);
    expect(scroller.scrollTop).toBe(bottom);
    expect(onAnnounce).toHaveBeenLastCalledWith("Reply 99 of 100");
    expect(latest()).toBeNull();

    await draw(items, { direction: 1 }, onAnnounce);
    expect(scroller.scrollTop).toBe(bottom);
    expect(onAnnounce).toHaveBeenLastCalledWith("No later replies");
  });

  it("reaches a reply outside the rendered window and stops at the first one", async () => {
    const items = turns(100);
    const onAnnounce = vi.fn();
    const scroller = await draw(items, null, onAnnounce);
    await act(async () => scroller.scrollTo({ top: 3 * 120 + 24 }));
    await act(async () => {});

    await draw(items, { direction: -1 }, onAnnounce);
    expect(topRow(scroller)).toBe("1");
    await draw(items, { direction: -1 }, onAnnounce);
    expect(topRow(scroller)).toBe("1");
    expect(onAnnounce).toHaveBeenLastCalledWith("No earlier replies");
  });

  it("keeps focus outside the list and moves focus that is in it to the reply", async () => {
    const items = turns(100);
    const onAnnounce = vi.fn();
    const scroller = await draw(items, null, onAnnounce);
    const composer = document.createElement("textarea");
    document.body.append(composer);
    composer.focus();

    await draw(items, { direction: -1 }, onAnnounce);
    expect(document.activeElement).toBe(composer);

    await act(async () => scroller.focus());
    await draw(items, { direction: -1 }, onAnnounce);
    expect(topRow(scroller)).toBe("193");
    expect(document.activeElement).toBe(document.querySelector('[data-index="193"]'));
  });

  it("loads the earlier page before the first loaded reply", async () => {
    const items = turns(5);
    const onAnnounce = vi.fn();
    const onLoadEarlier = vi.fn();
    const earlier = { before: "u0", offset: 100, header: "h" };
    const drawPaged = (replyJump: ReplyJumpRequest | null, loadingEarlier = false) =>
      act(async () =>
        root!.render(
          createElement(SessionTranscript, {
            session: { status: "ready", earlier, loadingEarlier } as unknown as ChatSession,
            items,
            replyJump,
            onAnnounce,
            onLoadEarlier,
          }),
        ),
      );
    await draw(items, null, onAnnounce);
    await drawPaged(null);
    // Replies 3, 2, and 1; reply 4 and 5 are in view at the bottom.
    for (let press = 0; press < 3; press++) await drawPaged({ direction: -1 });
    expect(onAnnounce).toHaveBeenLastCalledWith("Reply 1 of 5");
    expect(onLoadEarlier).not.toHaveBeenCalled();
    await drawPaged({ direction: -1 });
    expect(onLoadEarlier).toHaveBeenCalledOnce();
    expect(onAnnounce).toHaveBeenLastCalledWith("Loading earlier messages…");
    // A press while the page loads does not ask again.
    await drawPaged({ direction: -1 }, true);
    expect(onLoadEarlier).toHaveBeenCalledOnce();
  });

  it("ignores a jump asked for before the transcript mounted", async () => {
    const items = turns(100);
    const onAnnounce = vi.fn();
    const scroller = await draw(items, { direction: -1 }, onAnnounce);
    expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight);
    expect(onAnnounce).not.toHaveBeenCalled();
  });
});
