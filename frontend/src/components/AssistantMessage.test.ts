import { getByRole } from "@testing-library/dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { messageTime } from "../lib/format";
import { readAloud, readAloudTextLoaded, resetReadAloudForTest } from "../lib/read-aloud";
import { setLocale } from "../lib/i18n";
import type { ChatItem, ToolBlock } from "../lib/transcript";
import { clearUiErrors, uiErrors } from "../lib/ui-errors";
import { AssistantMessage } from "./AssistantMessage";

const control = vi.hoisted(() => ({ failTool: "", failMarkdown: false }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("../lib/toast", () => ({ toast }));

vi.mock("./ToolCard", () => ({
  ToolCard: ({ tool, stopped }: { tool: ToolBlock; stopped?: boolean }) => {
    if (tool.id === control.failTool) throw new Error("tool card failed");
    return `card ${tool.name}${stopped ? " stopped" : ""}`;
  },
}));
vi.mock("./Markdown", () => ({
  Markdown: ({ text }: { text: string }) => {
    if (control.failMarkdown) throw new Error("markdown failed");
    return `formatted ${text}`;
  },
}));

let root: Root | null = null;
let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  clearUiErrors();
  control.failTool = "";
  control.failMarkdown = false;
  toast.success.mockReset();
  toast.error.mockReset();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  consoleError.mockRestore();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
  setLocale("en");
});

type AssistantItem = Extract<ChatItem, { kind: "assistant" }>;

function message(): AssistantItem {
  return {
    kind: "assistant",
    id: "m1",
    blocks: [
      { kind: "text", text: "Here is the plan." },
      { kind: "tool", id: "t1", name: "read", args: { path: "a.ts" } },
      { kind: "tool", id: "t2", name: "bash", args: { command: "ls" } },
    ],
  };
}

// A plain root with no boundary above: before the region boundaries, one
// failing block unmounted the whole tree and left the container empty.
async function render(item: AssistantItem) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(AssistantMessage, { item })));
  // Let the lazy Markdown chunk resolve.
  await act(async () => {});
  return container;
}

describe("AssistantMessage error boundaries", () => {
  it("keeps the text and the other tool when one tool card fails", async () => {
    control.failTool = "t2";
    const container = await render(message());
    const text = container.textContent ?? "";
    expect(text).toContain("formatted Here is the plan.");
    expect(text).toContain("card read");
    expect(text).toContain("Could not display the bash tool call");
    expect(uiErrors().map((record) => record.region)).toEqual(["tool-card"]);
  });

  it("shows the text as plain text when formatting fails", async () => {
    control.failMarkdown = true;
    const container = await render(message());
    const text = container.textContent ?? "";
    expect(text).toContain("Here is the plan.");
    expect(text).not.toContain("formatted");
    expect(text).toContain("Formatting failed; showing plain text.");
    expect(text).toContain("card read");
    expect(text).toContain("card bash");
  });

  it("translates the inline notices", async () => {
    setLocale("zh");
    control.failTool = "t1";
    control.failMarkdown = true;
    const container = await render(message());
    const text = container.textContent ?? "";
    expect(text).toContain("无法显示 read 工具调用");
    expect(text).toContain("格式渲染失败，已按纯文本显示。");
  });
});

function answer(overrides: Partial<AssistantItem> = {}): AssistantItem {
  return {
    kind: "assistant",
    id: "m2",
    blocks: [
      { kind: "text", text: "# Plan\n\n- **one**" },
      { kind: "text", text: "```ts\nconst a = 1;\n```" },
    ],
    ...overrides,
  };
}

function stubClipboard(writeText: (text: string) => Promise<void>) {
  const spy = vi.fn(writeText);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: spy } });
  return spy;
}

function copyButton(container: HTMLElement) {
  return [...container.querySelectorAll("button")].find((b) => b.textContent === "Copy");
}

describe("AssistantMessage copy", () => {
  it("copies the Markdown source of every text block, not the rendered text", async () => {
    const writeText = stubClipboard(async () => {});
    const container = await render(answer());
    const button = copyButton(container);
    expect(button).toBeDefined();
    await act(async () => button!.click());
    expect(writeText).toHaveBeenCalledWith("# Plan\n\n- **one**\n\n```ts\nconst a = 1;\n```");
    expect(toast.success).toHaveBeenCalledWith("Message copied");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows the footer for Copy even without a time or usage", async () => {
    const container = await render(answer());
    const footer = container.querySelector("[data-slot=message-footer]");
    expect(footer?.querySelector("time")).toBeNull();
    expect(copyButton(container)).toBeDefined();
  });

  it("reveals Copy and the usage details on hover and on keyboard focus", async () => {
    const container = await render(
      answer({
        model: "m",
        usage: { totalTokens: 2000, cost: { total: 0.01 } } as AssistantItem["usage"],
      }),
    );
    const wrapper = copyButton(container)!.parentElement!;
    const usage = [...container.querySelectorAll("[data-slot=message-footer] > span")].find(
      (span) => span.textContent?.includes("2k tokens"),
    );
    expect(usage).toBeDefined();
    for (const element of [wrapper, usage!]) {
      expect(element.className).toContain("opacity-0");
      expect(element.className).toContain("group-hover/message:opacity-100");
      expect(element.className).toContain("group-focus-within/message:opacity-100");
    }
    expect(copyButton(container)!.hasAttribute("title")).toBe(false);
  });

  it("puts the always visible time first, before the hidden Copy and usage", async () => {
    const container = await render(
      answer({
        timestamp: "2026-12-02T09:30:00Z",
        model: "m",
        usage: { totalTokens: 2000, cost: { total: 0.01 } } as AssistantItem["usage"],
      }),
    );
    const footer = container.querySelector("[data-slot=message-footer]")!;
    const first = footer.firstElementChild!;
    expect(first.tagName).toBe("TIME");
    for (const later of [...footer.children].slice(1)) {
      expect(later.className).toContain("opacity-0");
    }
  });

  it("keeps the time flush with the answer when there is no Copy", async () => {
    // A streaming or folded message has a time but no ghost Copy button, which is
    // what the shared footer's padding reset keys on.
    const container = await render(answer({ live: true, timestamp: "2026-12-02T09:30:00Z" }));
    const footer = container.querySelector("[data-slot=message-footer]")!;
    expect(copyButton(container)).toBeUndefined();
    expect(footer.firstElementChild!.tagName).toBe("TIME");
    expect(footer.className.split(" ")).toContain("px-0");
    expect(footer.className.split(" ")).not.toContain("px-3");
  });

  it("shows an error toast when the clipboard refuses", async () => {
    stubClipboard(async () => {
      throw new Error("denied");
    });
    const container = await render(answer());
    await act(async () => copyButton(container)!.click());
    expect(toast.error).toHaveBeenCalledWith("Could not copy");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("offers no Copy while streaming, when folded into steps, or without text", async () => {
    for (const item of [
      answer({ live: true }),
      // A preamble folded into the thinking row is not the answer.
      {
        ...message(),
        blocks: [{ kind: "thinking", text: "think" }, ...message().blocks],
      } as AssistantItem,
      answer({
        blocks: [{ kind: "image", image: { type: "image", mimeType: "image/png", data: "AA==" } }],
      }),
      answer({ blocks: [{ kind: "text", text: "  " }] }),
    ]) {
      const container = await render(item);
      expect(copyButton(container)).toBeUndefined();
      await act(async () => root!.unmount());
      root = null;
      container.remove();
    }
  });

  it("labels Copy and its toast in Chinese", async () => {
    setLocale("zh");
    stubClipboard(async () => {});
    const container = await render(answer());
    const button = [...container.querySelectorAll("button")].find((b) => b.textContent === "复制");
    expect(button).toBeDefined();
    await act(async () => button!.click());
    expect(toast.success).toHaveBeenCalledWith("消息已复制");
  });
});

describe("AssistantMessage semantics", () => {
  it("is an article named by a heading for pi and its time, with a named Copy", async () => {
    const timestamp = "2026-12-02T09:30:00Z";
    const time = messageTime(timestamp);
    const container = await render(answer({ timestamp }));
    const article = getByRole(container, "article", { name: `pi, ${time}` });
    const heading = getByRole(article, "heading", { level: 2, name: `pi, ${time}` });
    // Hidden but selectable text would end up in copied chat text.
    expect(heading.className.split(" ")).toEqual(
      expect.arrayContaining(["sr-only", "select-none"]),
    );
    // The name keeps the visible label, so speech input can say "Copy".
    expect(getByRole(article, "button", { name: "Copy reply" }).textContent).toBe("Copy");
  });

  it("names the author without a time, and in Chinese", async () => {
    const plain = await render(answer());
    expect(getByRole(plain, "article", { name: "pi" })).toBeDefined();
    await act(async () => root!.unmount());
    root = null;
    plain.remove();
    setLocale("zh");
    const timestamp = "2026-12-02T09:30:00Z";
    const zh = await render(answer({ timestamp }));
    expect(getByRole(zh, "article", { name: `pi，${messageTime(timestamp)}` })).toBeDefined();
    expect(getByRole(zh, "button", { name: "复制回复" })).toBeDefined();
  });
});

describe("AssistantMessage stopped tool calls", () => {
  it("marks its tool calls stopped when the message was stopped or failed", async () => {
    for (const [stopReason, stopped] of [
      ["aborted", true],
      ["error", true],
      ["length", false],
      [undefined, false],
    ] as const) {
      const container = await render({ ...message(), stopReason });
      const text = container.textContent ?? "";
      expect(text.includes("card bash stopped"), String(stopReason)).toBe(stopped);
      await act(async () => root!.unmount());
      root = null;
      container.remove();
    }
  });
});

describe("AssistantMessage read aloud", () => {
  const speech = {
    enabled: true,
    baseUrl: "http://127.0.0.1:1/v1",
    model: "m",
    voice: "v",
    speed: 1,
  };
  const readButton = (container: HTMLElement) =>
    [...container.querySelectorAll("button")].find((el) =>
      ["Read aloud", "Stop reading"].includes(el.textContent?.trim() ?? ""),
    );
  let toggle: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    await readAloudTextLoaded();
    resetReadAloudForTest();
    toggle = vi.spyOn(readAloud, "toggle").mockImplementation(() => {});
  });

  afterEach(() => {
    toggle.mockRestore();
    resetReadAloudForTest();
  });

  it("is not offered until read aloud is on and set up", async () => {
    const container = await render(answer());
    expect(readButton(container)).toBeUndefined();
    await act(async () => readAloud.configure(speech));
    expect(readButton(container)!.textContent).toBe("Read aloud");
    await act(async () => readAloud.configure({ ...speech, enabled: false }));
    expect(readButton(container)).toBeUndefined();
  });

  it("reads the answer's Markdown and is hidden until hover", async () => {
    readAloud.configure(speech);
    const container = await render(answer());
    const button = readButton(container)!;
    expect(button.parentElement!.className).toContain("opacity-0");
    await act(async () => button.click());
    expect(toggle).toHaveBeenCalledExactlyOnceWith(
      "m2",
      "# Plan\n\n- **one**\n\n```ts\nconst a = 1;\n```",
    );
  });

  it.each([
    ["only code", answer({ blocks: [{ kind: "text", text: "```ts\nconst a = 1;\n```" }] })],
    ["still streaming", answer({ live: true })],
  ])("is not offered for a reply that is %s", async (_name, item) => {
    readAloud.configure(speech);
    const container = await render(item);
    expect(readButton(container)).toBeUndefined();
  });

  it("shows a busy stop button that stays visible on the reply being read", async () => {
    toggle.mockRestore();
    resetReadAloudForTest(
      () =>
        ({
          onStart: null,
          end: 0,
          pcm() {},
          encoded: async () => {},
          reached: () => new Promise<void>(() => {}),
          flush() {},
          ready: async () => {},
          finish: () => new Promise<void>(() => {}),
          close() {},
        }) as never,
    );
    readAloud.configure(speech);
    const container = await render(answer());
    await act(async () => readButton(container)!.click());
    const button = readButton(container)!;
    expect(button.textContent).toBe("Stop reading");
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.parentElement!.className).not.toContain("opacity-0");
    await act(async () => button.click());
    expect(readButton(container)!.textContent).toBe("Read aloud");
  });

  it("is translated", async () => {
    setLocale("zh");
    readAloud.configure(speech);
    const container = await render(answer());
    expect(container.textContent).toContain("朗读");
  });
});

describe("context edits", () => {
  const failed = (contextEdit?: "removed" | "replaced"): AssistantItem => ({
    kind: "assistant",
    id: "m3",
    blocks: [],
    error: "prompt is too long",
    stopReason: "error",
    contextEdit,
  });

  it("folds a failed reply that pi removed from the context", async () => {
    const container = await render({ ...failed("removed"), blocks: [{ kind: "text", text: "x" }] });
    expect(container.querySelector("[data-removed-failure]")?.textContent).toContain(
      "Failed reply, removed from context",
    );
    expect(container.querySelector("[data-slot=bubble]")).toBeNull();
  });

  it("shows a failed reply still in the context as an error", async () => {
    const container = await render({ ...failed(), blocks: [{ kind: "text", text: "x" }] });
    expect(container.querySelector("[data-removed-failure]")).toBeNull();
    expect(container.textContent).toContain("prompt is too long");
  });

  it("marks an edited reply", async () => {
    const container = await render(answer({ contextEdit: "replaced" }));
    expect(container.querySelector("[data-context-edit=replaced]")?.textContent).toBe(
      "Edited in context",
    );
  });
});
