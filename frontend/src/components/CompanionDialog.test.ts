import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Companion } from "../mygo";
import { CompanionDialog } from "./CompanionDialog";

function companion(over: Partial<Companion> = {}): Companion {
  return {
    id: "5f2b1a9e-3c4d-4e8f-9a1b-2c3d4e5f6a7b",
    name: "Code reviewer",
    description: "Reviews diffs",
    prompt: "Review.",
    avatar: "",
    hide: [],
    scope: "user",
    file: "code-reviewer.md",
    path: "/home/you/.brandy-agent/agent/agents/code-reviewer.md",
    revision: "r1",
    hasModel: false,
    hasTools: false,
    ...over,
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function render(value: Companion | null, onSave = vi.fn(async () => {})) {
  act(() =>
    root.render(
      createElement(CompanionDialog, {
        companion: value,
        onClose: () => {},
        onSave,
        onDelete: vi.fn(async () => {}),
      }),
    ),
  );
  return onSave;
}

const text = () => document.body.textContent ?? "";
const inputs = () => [
  ...document.querySelectorAll<HTMLInputElement>("input[data-slot=text-input]"),
];

function type(input: HTMLInputElement, value: string) {
  act(() => {
    input.setRangeText(value, 0, input.value.length, "end");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit() {
  const save = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "Save",
  )!;
  await act(async () => save.click());
}

describe("CompanionDialog", () => {
  it("edits the description and shows the file", async () => {
    const onSave = render(companion());
    expect(text()).toContain("/home/you/.brandy-agent/agent/agents/code-reviewer.md");
    expect(text()).not.toContain(
      "Model and tools in this file are kept but not applied by brandy.",
    );
    const [name, description] = inputs();
    expect(description!.value).toBe("Reviews diffs");
    type(name!, "Reviewer");
    type(description!, "Reviews pull requests");
    await submit();
    expect(onSave).toHaveBeenCalledWith({
      name: "Reviewer",
      description: "Reviews pull requests",
      prompt: "Review.",
      avatar: "",
      hide: [],
    });
  });

  it("checks a whole group or single sections to leave out", async () => {
    const onSave = render(companion({ hide: ["rules"] }));
    const box = (name: string) =>
      document.querySelector<HTMLElement>(`[role=checkbox][aria-label="${name}"]`)!;
    const builtIn = box("pi's built-in prompt");
    const own = box("Your and the project's content");
    // One of four sections: the group is neither checked nor empty.
    expect(builtIn.getAttribute("aria-checked")).toBe("mixed");
    expect(box("Usage guidelines").getAttribute("aria-checked")).toBe("true");
    expect(own.getAttribute("aria-checked")).toBe("false");
    await act(async () => builtIn.click());
    expect(builtIn.getAttribute("aria-checked")).toBe("true");
    await act(async () => own.click());
    await act(async () => box("Skill list").click());
    expect(own.getAttribute("aria-checked")).toBe("mixed");
    await submit();
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        hide: ["preamble", "tools", "rules", "docs", "addendum", "project_context"],
      }),
    );
  });

  it("notes model and tools that brandy keeps but does not apply", () => {
    render(companion({ hasTools: true }));
    expect(text()).toContain("Model and tools in this file are kept but not applied by brandy.");
  });

  it("names where a project companion is saved", () => {
    render(companion({ scope: "project" }));
    expect(text()).toContain(
      "Saved in this project's .pi/agents folder. Only this project uses it.",
    );
  });

  it("shows a save conflict and stays open", async () => {
    render(
      companion(),
      vi.fn(async () => {
        throw new Error("the companion file changed on disk; reopen it");
      }),
    );
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "the companion file changed on disk; reopen it",
    );
    expect(inputs()).toHaveLength(2);
  });
});
