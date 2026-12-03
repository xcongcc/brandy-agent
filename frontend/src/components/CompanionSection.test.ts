import { getByRole } from "@testing-library/dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import { pressWithMouse } from "../lib/test-press";
import type { Companion, List } from "../mygo";
import { CompanionSection } from "./CompanionSection";

function companion(over: Partial<Companion> = {}): Companion {
  return {
    id: "5f2b1a9e-3c4d-4e8f-9a1b-2c3d4e5f6a7b",
    name: "Code reviewer",
    description: "Reviews diffs",
    prompt: "Review.",
    avatar: "",
    scope: "user",
    file: "code-reviewer.md",
    path: "/home/you/.brandy-agent/agent/agents/code-reviewer.md",
    revision: "r1",
    hasModel: false,
    hasTools: false,
    ...over,
  };
}

function list(over: Partial<List> = {}): List {
  return {
    companions: [companion()],
    known: [],
    issues: [],
    userDir: "/home/you/.brandy-agent/agent/agents",
    projectHidden: false,
    renamed: [],
    indexResettable: false,
    ...over,
  };
}

let host: HTMLDivElement;
let root: Root;
const handlers = {
  onCreate: vi.fn(),
  onStart: vi.fn(),
  onEdit: vi.fn(),
  onRetry: vi.fn(),
  onReset: vi.fn(),
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  for (const fn of Object.values(handlers)) fn.mockClear();
  setLocale("en");
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function render(value: List | null) {
  act(() => root.render(createElement(CompanionSection, { list: value, ...handlers })));
}

const text = () => document.body.textContent ?? "";
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  );

describe("CompanionSection", () => {
  it("lists user and project companions and starts a chat", () => {
    render(
      list({
        companions: [
          companion(),
          companion({ id: "", name: "Lint fixer", scope: "project", file: "lint.md" }),
        ],
      }),
    );
    expect(text()).toContain("Code reviewer");
    expect(text()).toContain("Reviews diffs");
    // WCAG 2.5.3: the name is the visible text; the action is the description.
    const lint = getByRole(host, "button", {
      name: "Lint fixer Project Reviews diffs",
      description: "New chat",
    });
    getByRole(host, "button", { name: "Code reviewer Reviews diffs", description: "New chat" });
    act(() => lint.click());
    expect(handlers.onStart).toHaveBeenCalledWith(expect.objectContaining({ file: "lint.md" }));
  });

  it("shows avatar initials as generated content, not as part of a button label", () => {
    render(list());
    act(() => getByRole(host, "button", { name: "Companions" }).click());
    const start = getByRole(host, "button", { name: "New chat with Code reviewer" });
    expect(start.textContent).toBe("");
    expect(start.querySelector("[data-initial]")?.getAttribute("data-initial")).toBe("C");
  });

  it("says when an untrusted project's companions are hidden", () => {
    render(list({ projectHidden: true }));
    expect(text()).toContain(
      "Project companions in .brandy-agent/agents load after you trust this project.",
    );
  });

  it("lists files that could not be loaded with their reasons", async () => {
    render(
      list({
        issues: [
          {
            path: "/home/you/.brandy-agent/agent/agents/broken.md",
            scope: "user",
            code: "yaml",
            detail: "yaml: line 2: did not find expected key",
          },
          { path: "/repo/.brandy-agent/agents/twin.md", scope: "project", code: "duplicate-name" },
          { path: "/repo/.brandy-agent/agents/odd.md", scope: "project", code: "new-code" },
        ],
      }),
    );
    const trigger = button("3 companion files could not be loaded")!;
    expect(trigger).toBeDefined();
    await pressWithMouse(trigger);
    const popup = text();
    expect(popup).toContain("broken.md");
    expect(popup).toContain("The frontmatter is not valid YAML.");
    expect(popup).toContain("yaml: line 2: did not find expected key");
    expect(popup).toContain("Another file in this folder already uses this name.");
    // An unknown code is shown as is.
    expect(popup).toContain("new-code");
    expect(popup).toContain("/repo/.brandy-agent/agents/odd.md");
  });

  it("translates the reasons", async () => {
    setLocale("zh");
    render(list({ issues: [{ path: "/a/x.md", scope: "user", code: "missing-frontmatter" }] }));
    await pressWithMouse(button("1 个伙伴文件无法加载")!);
    expect(text()).toContain("文件开头没有 --- 包围的 frontmatter。");
  });

  it("offers Retry after a failed migration", () => {
    render(list({ companions: [], migrationError: "migrate companions: disk full" }));
    const alert = document.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain(
      "Companions could not be moved from settings.json to companion files.",
    );
    expect(alert.textContent).toContain("migrate companions: disk full");
    expect(text()).not.toContain("Save a role prompt to reuse in chats.");
    act(() => button("Retry")!.click());
    expect(handlers.onRetry).toHaveBeenCalledTimes(1);
  });

  it("offers Reset only for a damaged index", () => {
    render(list({ indexError: "companions.json is damaged: bad", indexResettable: true }));
    expect(text()).toContain("companions.json is damaged: bad");
    act(() => button("Reset index")!.click());
    expect(handlers.onReset).toHaveBeenCalledTimes(1);

    render(list({ indexError: "companions.json could not be read: denied" }));
    expect(button("Reset index")).toBeUndefined();
    expect(button("Retry")).toBeUndefined();
    expect(text()).toContain("Fix the file's permissions or remove it, then reopen the window.");
  });

  it("says which companions the migration renamed", () => {
    render(list({ renamed: [{ from: "Reviewer", to: "Reviewer (2)" }] }));
    expect(text()).toContain(
      "Reviewer was renamed Reviewer (2) because another companion uses that name.",
    );
  });
});
