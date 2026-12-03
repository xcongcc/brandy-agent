import { getByRole, queryAllByRole } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import type { ToolBlock } from "../lib/transcript";
import { ToolCard } from "./ToolCard";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  setLocale("en");
});

async function render(tool: ToolBlock, stopped?: boolean) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(ToolCard, { tool, stopped }));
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

describe("ToolCard long output", () => {
  it("caps Show all by the transcript height, not the window", async () => {
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
    const view = await render({
      ...tool,
      result: { id: "c1", name: "bash", text: lines, images: [], isError: false },
    });
    const click = (label: string) =>
      act(async () => {
        const button = [...view.container.querySelectorAll("button")].find(
          (b) => b.textContent?.trim() === label,
        );
        expect(button, label).toBeDefined();
        button!.click();
      });
    const pre = () => view.container.querySelector("pre");
    await act(async () => view.container.querySelector("button")!.click());
    expect(pre()!.className).toContain("max-h-48");
    await click("Show all");
    expect(pre()!.className).toContain("var(--transcript-height)");
    expect(pre()!.className).toContain("12rem");
    expect(pre()!.className).not.toMatch(/\d+[dsl]?v[hw]\b/);
    await click("Show less");
    expect(pre()!.className).toContain("max-h-48");
    await view.unmount();
  });
});

describe("ToolCard semantics", () => {
  const done = (over: Partial<NonNullable<ToolBlock["result"]>> = {}): ToolBlock => ({
    ...tool,
    result: { id: "c1", name: "bash", text: "ok", images: [], isError: false, ...over },
  });

  it("exposes the expanded state and the body it controls, by keyboard", async () => {
    const user = userEvent.setup();
    const view = await render(done());
    const header = getByRole(view.container, "button", { name: /Shell/ });
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(header.hasAttribute("aria-controls")).toBe(false);
    await user.tab();
    expect(document.activeElement).toBe(header);
    await user.keyboard("{Enter}");
    expect(header.getAttribute("aria-expanded")).toBe("true");
    const body = document.getElementById(header.getAttribute("aria-controls")!);
    expect(body?.textContent).toContain("ok");
    await user.keyboard(" ");
    expect(header.getAttribute("aria-expanded")).toBe("false");
    await view.unmount();
  });

  it("names the call's status, so a failed call does not read like a done one", async () => {
    const cases: [ToolBlock, string][] = [
      [tool, "Running"],
      [done({ isError: true }), "Failed"],
      [done(), "Completed"],
    ];
    for (const [block, status] of cases) {
      const view = await render(block);
      const header = getByRole(view.container, "button", { name: /Shell/ });
      expect(header.querySelector("[data-tool-status]")?.textContent).toBe(status);
      const statusClasses = header.querySelector("[data-tool-status]")?.className.split(" ");
      expect(statusClasses).toContain("sr-only");
      // Hidden text that is selectable ends up in copied chat text.
      expect(statusClasses).toContain("select-none");
      await view.unmount();
      view.container.remove();
    }
    setLocale("zh");
    const zh = await render(done({ isError: true }));
    expect(zh.container.querySelector("[data-tool-status]")?.textContent).toBe("失败");
    await zh.unmount();
  });

  it("renders a card with nothing to expand as text, not as a button", async () => {
    const view = await render({ kind: "tool", id: "c2", name: "todo", args: {} });
    expect(queryAllByRole(view.container, "button")).toHaveLength(0);
    expect(view.container.querySelector("[data-tool-status]")?.textContent).toBe("Running");
    await userEvent.setup().tab();
    expect(document.activeElement).toBe(document.body);
    await view.unmount();
  });

  it("exposes whether long output is shown in full", async () => {
    const user = userEvent.setup();
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
    const view = await render(done({ text: lines }));
    await user.click(getByRole(view.container, "button", { name: /Shell/ }));
    const toggle = getByRole(view.container, "button", { name: "Show all" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)?.tagName).toBe("PRE");
    await user.click(toggle);
    expect(
      getByRole(view.container, "button", { name: "Show less" }).getAttribute("aria-expanded"),
    ).toBe("true");
    await view.unmount();
  });
});

describe("ToolCard in a stopped message", () => {
  it("reads Stopped without a spinner when the message ended before the result", async () => {
    const view = await render(tool, true);
    const header = getByRole(view.container, "button", { name: /Shell/ });
    expect(header.querySelector("[data-tool-status]")?.textContent).toBe("Stopped");
    expect(header.textContent).toContain("Stopped");
    expect(header.querySelector(".animate-spin")).toBeNull();
    await view.unmount();
    view.container.remove();

    // A result that arrived before the stop keeps its own status.
    const done = await render(
      { ...tool, result: { id: "c1", name: "bash", text: "ok", images: [], isError: false } },
      true,
    );
    expect(done.container.querySelector("[data-tool-status]")?.textContent).toBe("Completed");
    await done.unmount();
    done.container.remove();

    const live = await render(tool);
    expect(live.container.querySelector("[data-tool-status]")?.textContent).toBe("Running");
    expect(live.container.querySelector(".animate-spin")).not.toBeNull();
    await live.unmount();
  });
});
