import userEvent from "@testing-library/user-event";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mockBootstrap } from "../lib/mock";
import type { Summary } from "../mygo";
import type { ChatSession } from "../store/chat";
import { Sidebar } from "./Sidebar";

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
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const alpha = { path: "/work/alpha", lastOpened: "" };
const beta = { path: "/work/beta", lastOpened: "" };

function summary(cwd: string, id: string, title: string): Summary {
  return {
    path: `${cwd}/${id}.jsonl`,
    id,
    title,
    cwd,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

const first = summary(alpha.path, "one", "First chat");
const second = summary(alpha.path, "two", "Second chat");
const third = summary(beta.path, "three", "Third chat");

// The second chat is open and active.
const live = {
  key: "live-2",
  cwd: alpha.path,
  path: second.path,
  name: "Second chat",
  firstMessage: "",
  status: "ready",
  streaming: false,
  dialogs: [],
} as unknown as ChatSession;

function props(over: Record<string, unknown> = {}) {
  return {
    boot: { ...mockBootstrap(), recents: [alpha, beta] },
    selected: alpha,
    onSelect: vi.fn(),
    onNewChat: vi.fn(),
    onOpenProject: vi.fn(),
    onSettings: vi.fn(),
    companions: null,
    companionProfiles: null,
    projectSessions: { [alpha.path]: [first, second], [beta.path]: [third] },
    openSessions: [live],
    activeKey: "live-2" as string | null,
    onOpenSummary: vi.fn(),
    onSelectOpen: vi.fn(),
    onDeleteSession: vi.fn(),
    onDeleteSessions: vi.fn(),
    ...over,
  };
}

function render(p = props()) {
  act(() => root.render(createElement(Sidebar, p)));
  return p;
}

const tree = () => host.querySelector<HTMLElement>('[role="tree"]')!;
const items = () => [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')];
const labels = (el: Element) =>
  (el.getAttribute("aria-labelledby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "");
/** The accessible name: the text of the aria-labelledby elements. */
const nameOf = (el: Element) => labels(el).join(" ");
/** The first labelling element: the item's title. */
const titleOf = (el: Element) => labels(el)[0];
/** A project item is its row; a chat item contains its row. */
const rowOf = (el: Element) =>
  el.matches("[data-tree-row]") ? el : el.querySelector(":scope > [data-tree-row]")!;
/** Elements below `root` that WebKit does not allow in a tree, up to each tree item. */
function webKitTreeProblems(root: Element): string[] {
  const problems: string[] = [];
  const queue = [...root.children];
  while (queue.length > 0) {
    const el = queue.shift()!;
    const role = el.getAttribute("role");
    if (role === "treeitem") continue;
    const allowed =
      role === "group" ||
      role === "presentation" ||
      (role === null && (el.tagName === "DIV" || el.tagName === "SPAN"));
    if (!allowed) problems.push(`${el.tagName.toLowerCase()}[role=${role}]`);
    queue.push(...el.children);
  }
  return problems;
}
const item = (title: string) => items().find((el) => titleOf(el) === title)!;
const focused = () => (document.activeElement ? titleOf(document.activeElement) : null);
const press = (keys: string) => act(() => userEvent.keyboard(keys));

describe("the project tree", () => {
  it("names every item by its visible text, title first, and hides the chevron, trash, and meta", () => {
    render();
    expect(host.querySelector("aside")?.getAttribute("aria-label")).toBe("Sidebar");
    expect(tree().getAttribute("aria-label")).toBe("Projects and chats");
    expect(items().map(titleOf)).toEqual(["alpha", "Second chat", "First chat", "beta"]);
    expect(nameOf(item("alpha"))).toBe("alpha");
    expect(nameOf(item("Second chat"))).toBe("Second chat Open");
    // WCAG 2.5.3: the name is the row's visible text, so it contains the label.
    for (const el of items()) {
      expect(nameOf(el).replace(/\s+/g, "")).toBe(rowOf(el).textContent?.replace(/\s+/g, ""));
    }
    expect(items().map((el) => el.getAttribute("aria-level"))).toEqual(["1", "2", "2", "1"]);
    expect(item("alpha").getAttribute("aria-expanded")).toBe("true");
    expect(item("beta").getAttribute("aria-expanded")).toBe("false");
    expect(item("beta").hasAttribute("aria-owns")).toBe(false);
    expect(item("Second chat").getAttribute("aria-current")).toBe("true");
    // The project item owns its chats' group.
    const group = document.getElementById(item("alpha").getAttribute("aria-owns")!);
    expect(group?.getAttribute("role")).toBe("group");
    expect(group?.children).toHaveLength(2);
    // Nothing inside an item is a tab stop or read on its own.
    for (const el of items()) {
      for (const control of rowOf(el).querySelectorAll("button, [role=checkbox]")) {
        expect((control as HTMLElement).tabIndex).toBe(-1);
        expect(control.closest("[aria-hidden]")).not.toBeNull();
      }
    }
    // The live chat's meta reads "Open"; the name reads it, the page does not twice.
    const row = rowOf(item("Second chat"));
    const meta = [...row.querySelectorAll("span")].find((span) => span.textContent === "Open")!;
    expect(meta.getAttribute("aria-hidden")).toBe("true");
    expect(row.querySelector("button")?.getAttribute("aria-hidden")).toBe("true");
    expect(item("First chat").getAttribute("aria-keyshortcuts")).toBe("Delete Backspace");
  });

  it("holds only what WebKit accepts in a tree, or VoiceOver loses it", () => {
    // WebKit's isValidTree: below the tree, up to each tree item, every element
    // is a treeitem, a group, role "presentation" (not "none"), or a div or
    // span without a role. Otherwise the whole tree becomes a generic element.
    render(props({ selected: beta, projectSessions: { [alpha.path]: [first], [beta.path]: [] } }));
    expect(item("beta").getAttribute("aria-expanded")).toBe("true");
    expect(tree().textContent).toContain("No chats yet.");
    expect(webKitTreeProblems(tree())).toEqual([]);
  });

  it("is one tab stop that lands on the active chat and remembers the last item", async () => {
    render();
    expect(items().filter((el) => el.tabIndex === 0)).toEqual([item("Second chat")]);
    const before = host.querySelector<HTMLElement>('[aria-label="Select chats"]')!;
    before.focus();
    await act(() => userEvent.tab());
    expect(focused()).toBe("Second chat");
    await act(() => userEvent.tab());
    expect(tree().contains(document.activeElement)).toBe(false);
    await act(() => userEvent.tab({ shift: true }));
    expect(focused()).toBe("Second chat");
    await press("{ArrowDown}");
    expect(focused()).toBe("First chat");
    await act(() => userEvent.tab());
    await act(() => userEvent.tab({ shift: true }));
    expect(focused()).toBe("First chat");
    expect(items().filter((el) => el.tabIndex === 0)).toEqual([item("First chat")]);
  });

  it("moves with Up, Down, Home, and End over the visible items", async () => {
    render();
    act(() => item("alpha").focus());
    await press("{ArrowDown}");
    expect(focused()).toBe("Second chat");
    await press("{ArrowDown}{ArrowDown}");
    expect(focused()).toBe("beta");
    // The last item: Down stays.
    await press("{ArrowDown}");
    expect(focused()).toBe("beta");
    await press("{Home}");
    expect(focused()).toBe("alpha");
    await press("{ArrowUp}");
    expect(focused()).toBe("alpha");
    await press("{End}");
    expect(focused()).toBe("beta");
    await press("{ArrowUp}");
    expect(focused()).toBe("First chat");
  });

  it("expands and collapses with Right and Left", async () => {
    render();
    act(() => item("beta").focus());
    await press("{ArrowRight}");
    expect(item("beta").getAttribute("aria-expanded")).toBe("true");
    expect(focused()).toBe("beta");
    await press("{ArrowRight}");
    expect(focused()).toBe("Third chat");
    await press("{ArrowLeft}");
    expect(focused()).toBe("beta");
    await press("{ArrowLeft}");
    expect(item("beta").getAttribute("aria-expanded")).toBe("false");
    expect(items().map(titleOf)).not.toContain("Third chat");
    await press("{ArrowUp}{ArrowLeft}");
    expect(focused()).toBe("alpha");
  });

  it("opens a chat or a project with Enter or Space", async () => {
    const p = render();
    act(() => item("First chat").focus());
    await press("{Enter}");
    expect(p.onOpenSummary).toHaveBeenCalledWith(first);
    act(() => item("Second chat").focus());
    await press(" ");
    expect(p.onSelectOpen).toHaveBeenCalledWith("live-2");
    act(() => item("beta").focus());
    await press("{Enter}");
    expect(p.onSelect).toHaveBeenCalledWith(beta);
    expect(item("beta").getAttribute("aria-expanded")).toBe("true");
  });

  it("deletes the focused chat with Delete or Backspace", async () => {
    const p = render();
    act(() => item("First chat").focus());
    await press("{Delete}");
    expect(p.onDeleteSession).toHaveBeenCalledWith(first.path);
    act(() => item("Second chat").focus());
    await press("{Backspace}");
    expect(p.onDeleteSession).toHaveBeenLastCalledWith(second.path);
    act(() => item("alpha").focus());
    await press("{Delete}");
    expect(p.onDeleteSession).toHaveBeenCalledTimes(2);
  });

  it("moves focus to a neighbour when the focused chat is deleted", async () => {
    const p = render();
    act(() => item("Second chat").focus());
    await press("{Delete}");
    expect(p.onDeleteSession).toHaveBeenCalledWith(second.path);
    // The confirmation returned focus to the item; then the list refreshes without it.
    render({
      ...p,
      openSessions: [],
      activeKey: null,
      projectSessions: { ...p.projectSessions, [alpha.path]: [first] },
    });
    expect(focused()).toBe("First chat");
    expect(items().filter((el) => el.tabIndex === 0)).toEqual([item("First chat")]);
    // The project's last chat: the item now at its place, the next project.
    render({
      ...p,
      openSessions: [],
      activeKey: null,
      projectSessions: { ...p.projectSessions, [alpha.path]: [] },
    });
    expect(focused()).toBe("beta");
  });

  it("toggles the checked state with Space in selection mode", async () => {
    const p = render();
    act(() => host.querySelector<HTMLElement>('[aria-label="Select chats"]')!.click());
    expect(tree().getAttribute("aria-multiselectable")).toBe("true");
    expect(item("First chat").getAttribute("aria-checked")).toBe("false");
    act(() => item("First chat").focus());
    await press(" ");
    expect(item("First chat").getAttribute("aria-checked")).toBe("true");
    expect(p.onOpenSummary).not.toHaveBeenCalled();
    // Delete does not act on a chat while selecting.
    await press("{Delete}");
    expect(p.onDeleteSession).not.toHaveBeenCalled();
    const box = item("First chat").querySelector<HTMLElement>("[role=checkbox]")!;
    expect(box.tabIndex).toBe(-1);
    // Tab leaves the tree without stopping on a checkbox.
    await act(() => userEvent.tab());
    expect(document.activeElement?.closest('[role="tree"]')).toBeNull();
  });

  it("enters the tree with Down from the search field", async () => {
    render();
    const search = host.querySelector<HTMLInputElement>(
      '[aria-label="Search projects and chats…"]',
    )!;
    act(() => search.focus());
    await act(() => userEvent.keyboard("third"));
    expect(items().map(titleOf)).toEqual(["beta", "Third chat"]);
    await press("{ArrowDown}");
    expect(focused()).toBe("beta");
    await act(() => userEvent.clear(search));
    await act(() => userEvent.keyboard("zzz"));
    expect(host.querySelector('[role="status"]')?.textContent).toBe("No projects or chats match.");
  });

  it.each([
    { name: "Second  chat", indexedTitle: "Second chat", query: "second chat", matches: true },
    {
      name: "a".repeat(90) + " suffix",
      indexedTitle: "a".repeat(89) + "…",
      query: "suffix",
      matches: false,
    },
  ])(
    "keeps a title match consistent when opening and closing: $query",
    async ({ name, indexedTitle, query, matches }) => {
      const indexed = { ...second, title: indexedTitle };
      const p = props({
        openSessions: [],
        activeKey: null,
        projectSessions: { [alpha.path]: [indexed] },
      });
      render(p);
      const search = host.querySelector<HTMLInputElement>(
        '[aria-label="Search projects and chats…"]',
      )!;
      await act(() => userEvent.type(search, query));
      const expected = matches ? ["alpha", indexedTitle] : [];
      expect(items().map(titleOf)).toEqual(expected);
      render({ ...p, openSessions: [{ ...live, name }], activeKey: "live-2" });
      expect(items().map(titleOf)).toEqual(expected);
      render(p);
      expect(items().map(titleOf)).toEqual(expected);
    },
  );

  it("keeps focus on a chat item when opening it gives the session a new key", async () => {
    const opening = { ...live, key: "path:x", status: "loading" } as unknown as ChatSession;
    const p = props({ openSessions: [opening], activeKey: "path:x" });
    render(p);
    act(() => item("Second chat").focus());
    const el = document.activeElement;
    render({
      ...p,
      openSessions: [{ ...opening, key: "live-9" } as ChatSession],
      activeKey: "live-9",
    });
    expect(document.activeElement).toBe(el);
    expect(el?.getAttribute("tabindex")).toBe("0");
  });
});
