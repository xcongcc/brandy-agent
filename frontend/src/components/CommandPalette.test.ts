import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "../lib/i18n";
import type { SearchHit } from "../mygo";
import { CommandPalette, type PaletteAction } from "./CommandPalette";

const searchSessions = vi.hoisted(() => vi.fn(async (): Promise<SearchHit[]> => []));
vi.mock("../lib/api", () => ({ api: { searchSessions } }));

const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
const scrollIntoView = vi.fn();

beforeEach(() => {
  // jsdom does not implement scrollIntoView.
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: scrollIntoView,
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  if (original) Object.defineProperty(Element.prototype, "scrollIntoView", original);
  else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  scrollIntoView.mockReset();
  searchSessions.mockClear();
  setLocale("en");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

// Groups interleave in source order, as the app's own action list does.
function interleaved(run: (id: string) => void): PaletteAction[] {
  return (
    [
      ["new", "Session"],
      ["open", "Workspace"],
      ["tree", "Session"],
      ["worktrees", "Workspace"],
      ["login", "Providers"],
      ["clone", "Session"],
    ] as const
  ).map(([id, group]) => ({ id, label: id, translate: false, group, run: () => run(id) }));
}

async function withPalette(
  check: (input: HTMLInputElement, run: ReturnType<typeof vi.fn>) => void | Promise<void>,
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const run = vi.fn();
  try {
    act(() =>
      root.render(
        createElement(CommandPalette, {
          open: true,
          onOpenChange: () => {},
          actions: interleaved(run),
        }),
      ),
    );
    const input = document.body.querySelector<HTMLInputElement>("input");
    if (!input) throw new Error("CommandPalette did not render its search field");
    await check(input, run);
  } finally {
    act(() => root.unmount());
  }
}

function press(input: HTMLInputElement, key: string) {
  act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

function rows() {
  return [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.textContent && !button.closest("[data-slot=kbd]"),
  );
}

function highlighted() {
  return rows()
    .filter((row) => row.className.includes("bg-surface-2 text-fg"))
    .map((row) => row.textContent);
}

it("moves through rows in the order they are shown", () =>
  withPalette((input) => {
    const shown = rows().map((row) => row.textContent);
    expect(shown).toEqual(["new", "tree", "clone", "open", "worktrees", "login"]);
    expect(highlighted()).toEqual(["new"]);
    const seen = [];
    for (let step = 0; step < shown.length; step++) {
      press(input, "ArrowDown");
      seen.push(highlighted()[0]);
    }
    expect(seen).toEqual(["tree", "clone", "open", "worktrees", "login", "new"]);
    press(input, "ArrowUp");
    expect(highlighted()).toEqual(["login"]);
  }));

it("runs the highlighted row on Enter", () =>
  withPalette((input, run) => {
    press(input, "ArrowDown");
    press(input, "ArrowDown");
    press(input, "ArrowDown");
    expect(highlighted()).toEqual(["open"]);
    press(input, "Enter");
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("open");
  }));

it("scrolls the row selected with the keyboard into view", () =>
  withPalette((input) => {
    expect(scrollIntoView).not.toHaveBeenCalled();
    press(input, "ArrowDown");
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(
      rows().find((row) => row.textContent === "tree"),
    );
  }));

it("does not scroll when a row is hovered", () =>
  withPalette(() => {
    const target = rows().find((row) => row.textContent === "login");
    if (!target) throw new Error("missing row");
    act(() => {
      target.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(highlighted()).toEqual(["login"]);
    expect(scrollIntoView).not.toHaveBeenCalled();
  }));

function hit(id: string, title: string): SearchHit {
  return {
    path: `/sessions/${id}.jsonl`,
    id,
    title,
    cwd: "/work",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    snippet: "…match…",
    role: "user",
  };
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    input.setRangeText(value, 0, input.value.length, "end");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

// Session titles are user content: shown as is, and an empty one reads New chat.
it.each([
  ["en", "New chat"],
  ["zh", "新对话"],
])("labels session hits untranslated in %s", async (locale, untitled) => {
  setLocale(locale);
  vi.useFakeTimers();
  searchSessions.mockResolvedValue([hit("named", "New chat"), hit("untitled", "")]);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        createElement(CommandPalette, {
          open: true,
          onOpenChange: () => {},
          actions: [
            { id: "settings", label: "Settings", group: "View", translate: false, run() {} },
          ],
          workspace: "/work",
          onOpenSession: () => {},
        }),
      ),
    );
    const input = document.body.querySelector<HTMLInputElement>("input")!;
    type(input, "match");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(searchSessions).toHaveBeenCalledWith("/work", "match", 8);
    const shown = rows().map((row) => row.textContent);
    expect(shown).toEqual(["New chat…match…", `${untitled}…match…`]);

    // An untranslated label matches only its own text.
    type(input, "设置");
    expect(rows().map((row) => row.textContent)).not.toContain("Settings");
    type(input, "Settings");
    expect(rows().map((row) => row.textContent)).toContain("Settings");
  } finally {
    act(() => root.unmount());
  }
});

it("names its search field and keeps an IME Enter from running a row", () =>
  withPalette((input, run) => {
    expect(input.dataset.slot).toBe("text-input");
    expect(input.getAttribute("aria-label")).toBe("Search commands, sessions, and settings…");
    for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
      act(() => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
        );
      });
    }
    expect(run).not.toHaveBeenCalled();
    press(input, "Enter");
    expect(run).toHaveBeenCalledWith("new");
  }));
