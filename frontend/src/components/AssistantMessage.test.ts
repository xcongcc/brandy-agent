import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import type { ChatItem, ToolBlock } from "../lib/transcript";
import { clearUiErrors, uiErrors } from "../lib/ui-errors";
import { AssistantMessage } from "./AssistantMessage";

const control = vi.hoisted(() => ({ failTool: "", failMarkdown: false }));

vi.mock("./ToolCard", () => ({
  ToolCard: ({ tool }: { tool: ToolBlock }) => {
    if (tool.id === control.failTool) throw new Error("tool card failed");
    return `card ${tool.name}`;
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
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  consoleError.mockRestore();
  vi.unstubAllGlobals();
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
