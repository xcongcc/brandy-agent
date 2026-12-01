import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CommandPalette, type PaletteAction } from "./CommandPalette";

vi.mock("../lib/api", () => ({ api: { searchSessions: async () => [] } }));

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
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

// Groups interleave in source order, as the app's own action list does.
function interleaved(run: (id: string) => void): PaletteAction[] {
  return [
    ["new", "Session"],
    ["open", "Workspace"],
    ["tree", "Session"],
    ["worktrees", "Workspace"],
    ["login", "Providers"],
    ["clone", "Session"],
  ].map(([id, group]) => ({ id: id!, label: id!, group: group!, run: () => run(id!) }));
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
