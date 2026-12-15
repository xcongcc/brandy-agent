import userEvent from "@testing-library/user-event";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { COMPACT_FOCUS_LIMIT } from "../lib/compact-focus";
import { setPlatform } from "../lib/platform";
import { CompactFocusDialog } from "./CompactFocusDialog";

let host: HTMLDivElement;
let root: Root;
let opener: HTMLButtonElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setPlatform("linux");
  opener = document.createElement("button");
  host = document.createElement("div");
  document.body.append(opener, host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  setPlatform("");
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const frames = async (count: number) => {
  for (let i = 0; i < count; i++)
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
};

function show(props: { busy?: boolean } = {}) {
  const onCompact = vi.fn();
  const onOpenChange = vi.fn((open: boolean) => render(open));
  const render = (open: boolean) =>
    act(() =>
      root.render(createElement(CompactFocusDialog, { open, onOpenChange, onCompact, ...props })),
    );
  opener.focus();
  render(true);
  const field = () => document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea');
  const compact = () =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent === "Compact",
    );
  return { onCompact, onOpenChange, field, compact };
}

it("needs a focus before it compacts", async () => {
  const { field, compact, onCompact } = show();
  await frames(2);
  expect(document.activeElement).toBe(field());
  expect(compact()?.disabled).toBe(true);
  // The hint says why Compact is unavailable.
  const hint = document.getElementById(field()!.getAttribute("aria-describedby")!);
  expect(hint?.textContent).toBe("Enter a focus to compact with it.");
  await act(() => userEvent.keyboard("   {Control>}{Enter}{/Control}"));
  expect(hint?.textContent).toBe("Enter a focus to compact with it.");
  expect(onCompact).not.toHaveBeenCalled();
});

it("sends the trimmed focus with Ctrl+Enter, closes, and returns focus to the opener", async () => {
  const { field, onCompact, onOpenChange } = show();
  await frames(2);
  await act(() => userEvent.keyboard("  keep the 失败 tests{Enter}and next steps  "));
  // Enter alone is a newline, not a submit.
  expect(onCompact).not.toHaveBeenCalled();
  expect(field()?.value).toBe("  keep the 失败 tests\nand next steps  ");
  await act(() => userEvent.keyboard("{Control>}{Enter}{/Control}"));
  await frames(3);
  expect(onCompact).toHaveBeenCalledExactlyOnceWith("keep the 失败 tests\nand next steps");
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it("refuses a focus over the limit, counted in characters", async () => {
  const { field, compact, onCompact } = show();
  await frames(2);
  const input = field()!;
  const set = async (value: string) => {
    await act(() => userEvent.clear(input));
    await act(() => userEvent.paste(value));
  };
  // Astral characters are two UTF-16 units each but one character to Go.
  await set("😀".repeat(COMPACT_FOCUS_LIMIT));
  expect(input.value).toHaveLength(2 * COMPACT_FOCUS_LIMIT);
  expect(compact()?.disabled).toBe(false);
  expect(input.getAttribute("aria-invalid")).toBeNull();
  await set("压".repeat(COMPACT_FOCUS_LIMIT + 1));
  expect(compact()?.disabled).toBe(true);
  expect(input.getAttribute("aria-invalid")).toBe("true");
  const hint = document.getElementById(input.getAttribute("aria-describedby")!);
  expect(hint?.textContent).toContain("4,001 of 4,000 characters");
  await act(() => userEvent.keyboard("{Control>}{Enter}{/Control}"));
  expect(onCompact).not.toHaveBeenCalled();
});

it("waits while pi is compacting", async () => {
  const { compact } = show({ busy: true });
  await frames(2);
  await act(() => userEvent.keyboard("keep the tests"));
  expect(compact()?.disabled).toBe(true);
  expect(document.body.textContent).toContain("pi is compacting this chat.");
});
