import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { setLocale } from "../lib/i18n";
import type { ToolBlock } from "../lib/transcript";
import { ToolCard } from "./ToolCard";

afterEach(() => {
  document.body.innerHTML = "";
  setLocale("en");
});

async function render(tool: ToolBlock) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(ToolCard, { tool }));
  });
  return { container, unmount: () => act(async () => root.unmount()) };
}

const tool: ToolBlock = { kind: "tool", id: "c1", name: "bash", args: { command: "bun install" } };

describe("ToolCard Auto badge", () => {
  it("marks an AI-approved call with the reason, outside the header button", async () => {
    const view = await render({
      ...tool,
      approval: { toolCallId: "c1", reason: "Installs deps.", model: "p/m", cached: false },
    });
    const badge = view.container.querySelector<HTMLElement>("[data-auto-approved]")!;
    expect(badge.textContent).toContain("Auto-approved");
    expect(badge.textContent).toContain("Installs deps.");
    expect(badge.getAttribute("aria-label")).toBe("Auto-approved: Installs deps.");
    expect(badge.parentElement?.closest("button")).toBeNull();
    await view.unmount();
  });

  it("shows no badge for other calls and translates the label", async () => {
    const plain = await render(tool);
    expect(plain.container.querySelector("[data-auto-approved]")).toBeNull();
    await plain.unmount();
    setLocale("zh");
    const zh = await render({
      ...tool,
      approval: { toolCallId: "c1", reason: "Installs deps.", model: "p/m", cached: true },
    });
    expect(zh.container.querySelector("[data-auto-approved]")!.textContent).toContain("已自动授权");
    await zh.unmount();
  });
});
