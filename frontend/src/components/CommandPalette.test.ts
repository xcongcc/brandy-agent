import userEvent from "@testing-library/user-event";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "../lib/i18n";
import type { SearchHit } from "../mygo";
import { CommandPalette, type PaletteAction } from "./CommandPalette";

const searchSessions = vi.hoisted(() =>
  vi.fn(
    async (
      _workspace: string,
      _query: string,
      _limit: number,
      _signal: AbortSignal,
    ): Promise<SearchHit[]> => [],
  ),
);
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
  searchSessions.mockReset();
  searchSessions.mockResolvedValue([]);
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

async function waitForInputFocus(input: HTMLInputElement) {
  if (document.activeElement === input) return;
  const listener = new AbortController();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      input.addEventListener("focus", () => resolve(), { once: true, signal: listener.signal });
      deadline = setTimeout(
        () => reject(new Error("Command palette search did not receive focus")),
        2_000,
      );
    });
  } finally {
    clearTimeout(deadline);
    listener.abort();
  }
}

function press(input: HTMLInputElement, key: string) {
  act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

function rows() {
  return [...document.body.querySelectorAll<HTMLElement>('[role="option"]')];
}

function highlighted() {
  return rows()
    .filter((row) => row.hasAttribute("data-highlighted"))
    .map((row) => row.textContent);
}

/** The option the input points to through aria-activedescendant. */
function active(input: HTMLInputElement) {
  const id = input.getAttribute("aria-activedescendant");
  return id ? document.getElementById(id)?.textContent : null;
}

it("is a combobox over a listbox of labelled groups", () =>
  withPalette((input) => {
    expect(input.getAttribute("role")).toBe("combobox");
    const listbox = document.getElementById(input.getAttribute("aria-controls") ?? "");
    expect(listbox?.getAttribute("role")).toBe("listbox");
    const groups = [...listbox!.querySelectorAll('[role="group"]')];
    expect(
      groups.map(
        (group) =>
          document.getElementById(group.getAttribute("aria-labelledby") ?? "")?.textContent,
      ),
    ).toEqual(["Session", "Workspace", "Providers"]);
    // Rows are options, not Tab stops.
    expect(rows().every((row) => row.tabIndex === -1)).toBe(true);
    expect(document.body.querySelectorAll('[role="dialog"] button')).toHaveLength(0);
  }));

it("moves through rows in the order they are shown", async () =>
  withPalette(async (input) => {
    const shown = rows().map((row) => row.textContent);
    expect(shown).toEqual(["new", "tree", "clone", "open", "worktrees", "login"]);
    expect(highlighted()).toEqual(["new"]);
    expect(active(input)).toBe("new");
    await waitForInputFocus(input);
    const seen = [];
    for (let step = 0; step < shown.length - 1; step++) {
      await act(() => userEvent.keyboard("{ArrowDown}"));
      expect(active(input)).toBe(highlighted()[0]);
      seen.push(highlighted()[0]);
    }
    expect(seen).toEqual(["tree", "clone", "open", "worktrees", "login"]);
    await act(() => userEvent.keyboard("{ArrowUp}"));
    expect(highlighted()).toEqual(["worktrees"]);
  }));

it("runs the highlighted row on Enter", async () =>
  withPalette(async (input, run) => {
    await waitForInputFocus(input);
    await act(() => userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}"));
    expect(highlighted()).toEqual(["open"]);
    await act(() => userEvent.keyboard("{Enter}"));
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("open");
  }));

it("runs a clicked row", async () =>
  withPalette(async (_, run) => {
    const row = rows().find((r) => r.textContent === "login")!;
    await act(() => userEvent.click(row));
    expect(run).toHaveBeenCalledWith("login");
  }));

it("announces the result count after typing pauses", async () => {
  vi.useFakeTimers();
  await withPalette(async (input) => {
    const status = () => document.body.querySelector('[aria-live="polite"].sr-only')?.textContent;
    type(input, "o");
    expect(status()).toBe("");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(status()).toBe(`${rows().length} results`);
    type(input, "zzz");
    expect(status()).toBe("");
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe("Nothing found.");
  });
});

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
  ["en", "New chat", "Title only: session exceeds the text search limit"],
  ["zh", "新对话", "会话过大，仅匹配标题"],
])(
  "labels session hits and marks an oversized title match in %s",
  async (locale, untitled, notice) => {
    setLocale(locale);
    vi.useFakeTimers();
    const oversized = {
      ...hit("named", "New chat"),
      snippet: "New chat",
      role: undefined,
      titleOnly: true,
    };
    searchSessions.mockResolvedValue([oversized, hit("untitled", "")]);
    const onOpenSession = vi.fn();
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
            onOpenSession,
          }),
        ),
      );
      const input = document.body.querySelector<HTMLInputElement>("input")!;
      type(input, "match");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(searchSessions).toHaveBeenCalledWith("/work", "match", 8, expect.any(AbortSignal));
      const shown = rows().map((row) => row.textContent);
      expect(shown).toEqual([`New chat${notice}`, `${untitled}…match…`]);
      expect(active(input)).toBe(`New chat${notice}`);
      vi.useRealTimers();
      await waitForInputFocus(input);
      await act(() => userEvent.keyboard("{Enter}"));
      expect(onOpenSession).toHaveBeenCalledExactlyOnceWith(oversized);

      // An untranslated label matches only its own text.
      type(input, "设置");
      expect(rows().map((row) => row.textContent)).not.toContain("Settings");
      type(input, "Settings");
      expect(rows().map((row) => row.textContent)).toContain("Settings");
    } finally {
      act(() => root.unmount());
    }
  },
);

it("names its search field and keeps an IME Enter from running a row", async () =>
  withPalette(async (input, run) => {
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

/** Renders a palette over /work whose session searches stay pending. */
function withPendingSearches(onOpenSession = vi.fn()) {
  const pending: { signal: AbortSignal; resolve: (hits: SearchHit[]) => void }[] = [];
  searchSessions.mockImplementation(
    (_workspace, _query, _limit, signal) =>
      new Promise<SearchHit[]>((resolve) => pending.push({ signal, resolve })),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (open: boolean, workspace = "/work") =>
    act(() =>
      root.render(
        createElement(CommandPalette, {
          open,
          onOpenChange: () => {},
          actions: [],
          workspace,
          onOpenSession,
        }),
      ),
    );
  render(true);
  const input = document.body.querySelector<HTMLInputElement>("input")!;
  return { pending, input, render, unmount: () => act(() => root.unmount()) };
}

async function debounce() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });
}

it("aborts a session search that a newer query supersedes and drops its late result", async () => {
  vi.useFakeTimers();
  const palette = withPendingSearches();
  try {
    type(palette.input, "first");
    await debounce();
    expect(palette.pending).toHaveLength(1);
    type(palette.input, "second");
    expect(palette.pending[0]!.signal.aborted).toBe(true);
    await debounce();
    expect(palette.pending).toHaveLength(2);
    expect(palette.pending[1]!.signal.aborted).toBe(false);

    await act(async () => palette.pending[0]!.resolve([hit("late", "Late result")]));
    expect(rows().map((row) => row.textContent)).toEqual([]);
    await act(async () => palette.pending[1]!.resolve([hit("fresh", "Fresh result")]));
    expect(rows().map((row) => row.textContent)).toEqual(["Fresh result…match…"]);
  } finally {
    palette.unmount();
  }
});

it("aborts a pending session search when the palette closes", async () => {
  vi.useFakeTimers();
  const palette = withPendingSearches();
  try {
    type(palette.input, "pending");
    await debounce();
    expect(palette.pending).toHaveLength(1);
    palette.render(false);
    expect(palette.pending[0]!.signal.aborted).toBe(true);
  } finally {
    palette.unmount();
  }
});

it.each(["query", "workspace"])(
  "shows only current session results during %s replacement",
  async (change) => {
    vi.useFakeTimers();
    const onOpenSession = vi.fn();
    const palette = withPendingSearches(onOpenSession);
    try {
      type(palette.input, "first");
      await debounce();
      const first = hit("first", "First result");
      await act(async () => palette.pending[0]!.resolve([first]));
      expect(rows().map((row) => row.textContent)).toEqual(["First result…match…"]);
      if (change === "query") type(palette.input, "second");
      else palette.render(true, "/other");
      expect(rows()).toHaveLength(0);
      press(palette.input, "Enter");
      expect(onOpenSession).not.toHaveBeenCalled();
      expect(palette.pending[0]!.signal.aborted).toBe(true);
      await debounce();
      expect(palette.pending).toHaveLength(2);
      expect(rows()).toHaveLength(0);
      press(palette.input, "Enter");
      expect(onOpenSession).not.toHaveBeenCalled();
      const second = hit("second", "Second result");
      await act(async () => palette.pending[1]!.resolve([second]));
      expect(rows().map((row) => row.textContent)).toEqual(["Second result…match…"]);
      expect(active(palette.input)).toBe("Second result…match…");
      press(palette.input, "Enter");
      expect(onOpenSession).toHaveBeenCalledExactlyOnceWith(second);
    } finally {
      palette.unmount();
      for (const pending of palette.pending) pending.resolve([]);
    }
  },
);

it("runs an afterClose row only once the palette has closed", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const order: string[] = [];
  const actions: PaletteAction[] = [
    {
      id: "later",
      label: "later",
      translate: false,
      group: "Session",
      afterClose: true,
      run: () =>
        order.push(`later, open: ${Boolean(document.querySelector("[data-slot=dialog-popup]"))}`),
    },
  ];
  const render = (open: boolean) =>
    act(() =>
      root.render(
        createElement(CommandPalette, {
          open,
          onOpenChange: (next) => {
            order.push("close");
            render(next);
          },
          actions,
        }),
      ),
    );
  try {
    render(true);
    const option = document.body.querySelector<HTMLElement>('[role="option"]')!;
    act(() => option.click());
    // Not inside the click: the row would still see the palette.
    expect(order).toEqual(["close"]);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(order).toEqual(["close", "later, open: false"]);
  } finally {
    act(() => root.unmount());
  }
});
