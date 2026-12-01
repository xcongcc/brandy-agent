import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Info, Worktree } from "../mygo";
import { WorktreeDialog } from "./WorktreeDialog";

const api = vi.hoisted(() => ({
  workspaceTrust: vi.fn(),
  worktrees: vi.fn(),
  addWorktree: vi.fn(),
  removeWorktree: vi.fn(),
}));
vi.mock("../lib/api", () => ({ api }));

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("../lib/toast", () => ({ toast }));

function trust(over: Partial<Info> = {}): Info {
  return {
    path: "/repo",
    requiresTrust: false,
    resources: [],
    decision: "trusted",
    source: "none",
    effective: true,
    changed: false,
    gitAllowed: true,
    gitRoot: "/repo",
    ...over,
  };
}

const main: Worktree = { path: "/repo", branch: "main", head: "abc" };
const feature: Worktree = { path: "/wt/feature", branch: "feature", head: "def" };

let container: HTMLDivElement;
let root: Root;
const onRequestTrust = vi.fn();

function render(open: boolean, trustRevision = 0) {
  act(() =>
    root.render(
      createElement(WorktreeDialog, {
        open,
        onOpenChange: () => {},
        workspace: "/repo",
        onOpen: () => {},
        trustRevision,
        onRequestTrust,
      }),
    ),
  );
}

async function flush() {
  await act(async () => {});
}

function buttonByText(text: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

function input(label: string) {
  const el = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!el) throw new Error(`input ${label} not found`);
  return el;
}

function type(el: HTMLInputElement, value: string) {
  act(() => {
    el.setRangeText(value, 0, el.value.length, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const fn of [...Object.values(api), ...Object.values(toast), onRequestTrust]) {
    fn.mockReset();
  }
  api.workspaceTrust.mockResolvedValue(trust());
  api.worktrees.mockResolvedValue([main]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("project trust", () => {
  it("lists no worktrees in an untrusted repository and reloads after trust", async () => {
    api.workspaceTrust.mockResolvedValueOnce(trust({ gitAllowed: false }));
    render(true);
    await flush();
    expect(api.worktrees).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Worktrees need project trust");
    expect(input("Absolute path").disabled).toBe(true);
    expect(buttonByText("Create worktree")?.disabled).toBe(true);

    act(() => buttonByText("Review trust")?.click());
    expect(onRequestTrust).toHaveBeenCalledTimes(1);

    // App closes this dialog, shows the trust dialog, then reopens it with a
    // new revision.
    render(false, 0);
    await flush();
    render(true, 1);
    await flush();
    expect(api.workspaceTrust).toHaveBeenCalledTimes(2);
    expect(api.worktrees).toHaveBeenCalledWith("/repo");
    expect(document.body.textContent).toContain("main");
    expect(input("Absolute path").disabled).toBe(false);
  });

  it("says when the project is not a repository", async () => {
    api.workspaceTrust.mockResolvedValue(trust({ gitRoot: undefined }));
    render(true);
    await flush();
    expect(document.body.textContent).toContain("Not a git repository");
    expect(buttonByText("Review trust")).toBeUndefined();
    expect(api.worktrees).not.toHaveBeenCalled();
  });
});

describe("creating a worktree", () => {
  async function fill() {
    render(true);
    await flush();
    type(input("Absolute path"), "/wt/feature");
    type(input("new branch"), "feature");
    expect(api.worktrees).toHaveBeenCalledTimes(1);
  }

  it("keeps the form when git fails and reads the list again", async () => {
    await fill();
    api.addWorktree.mockRejectedValueOnce(new Error("branch exists"));
    act(() => buttonByText("Create worktree")?.click());
    await flush();
    expect(toast.error).toHaveBeenCalledWith("branch exists");
    expect(input("Absolute path").value).toBe("/wt/feature");
    expect(api.worktrees).toHaveBeenCalledTimes(2);
  });

  it("reloads, clears the form, and warns when the trust was not saved", async () => {
    await fill();
    api.addWorktree.mockResolvedValueOnce({ trustSaved: false });
    api.worktrees.mockResolvedValue([main, feature]);
    act(() => buttonByText("Create worktree")?.click());
    await flush();
    expect(api.addWorktree).toHaveBeenCalledWith("/repo", "/wt/feature", "feature", true);
    expect(toast.warning).toHaveBeenCalledWith(
      "Worktree created, but its trust could not be saved. Trust it when you open it.",
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(input("Absolute path").value).toBe("");
    expect(document.body.textContent).toContain("/wt/feature");
  });

  it("confirms a worktree whose trust was saved", async () => {
    await fill();
    api.addWorktree.mockResolvedValueOnce({ trustSaved: true });
    act(() => buttonByText("Create worktree")?.click());
    await flush();
    expect(toast.success).toHaveBeenCalledWith("Worktree created");
    expect(toast.warning).not.toHaveBeenCalled();
  });
});
