import userEvent from "@testing-library/user-event";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { parseSlimStatus } from "../lib/context-slim";
import { pressWithMouse } from "../lib/test-press";
import { SlimContextDialog } from "./SlimContextDialog";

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

const frames = async (count: number) => {
  for (let i = 0; i < count; i++)
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
};

const TURNS = parseSlimStatus(
  JSON.stringify({
    turns: [
      [0, 1, 0, 1, 500],
      [1, 1, 0, 1, 500],
      [2, 3, 1, 2, 9600],
    ],
  }),
);

function show(props: { turns?: ReturnType<typeof parseSlimStatus>; busy?: boolean } = {}) {
  const onSlim = vi.fn();
  const onOpenChange = vi.fn((open: boolean) => render(open));
  const render = (open: boolean) =>
    act(() =>
      root.render(
        createElement(SlimContextDialog, {
          open,
          onOpenChange,
          onSlim,
          turns: "turns" in props ? props.turns! : TURNS,
          busy: props.busy,
        }),
      ),
    );
  render(true);
  const preview = () => document.querySelector("[data-slim-preview]")?.textContent ?? "";
  const slim = () =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent === "Slim",
    )!;
  return { onSlim, onOpenChange, preview, slim };
}

it("previews the turns before the two it keeps by default and slims them", async () => {
  const { preview, slim, onSlim, onOpenChange } = show();
  await frames(2);
  // The keep selector has focus, not the button that slims.
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Keep intact");
  expect(preview()).toContain("3 tool outputs, 1 image, 2 thinking blocks");
  expect(preview()).toContain("about 10k tokens");
  await act(() => userEvent.click(slim()));
  expect(onSlim).toHaveBeenCalledExactlyOnceWith(2);
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it("updates the preview when fewer turns are kept", async () => {
  const { preview, slim, onSlim } = show();
  await frames(1);
  await pressWithMouse(document.querySelector<HTMLElement>('[aria-label="Keep intact"]')!);
  const options = [...document.querySelectorAll<HTMLElement>("[role=option]")];
  expect(options.map((o) => o.textContent?.trim())).toEqual([
    "The last turn",
    "The last 2 turns",
    "The last 3 turns",
    "The last 5 turns",
    "The last 10 turns",
  ]);
  await act(async () => options[0]!.click());
  expect(preview()).toContain("4 tool outputs, 1 image, 3 thinking blocks");
  await act(() => userEvent.click(slim()));
  expect(onSlim).toHaveBeenCalledExactlyOnceWith(1);
});

it("offers nothing when no turn is old enough, the preview is missing, or pi is busy", async () => {
  const empty = show({ turns: [] });
  expect(empty.preview()).toBe("Nothing to slim before the turns you keep.");
  expect(empty.slim().disabled).toBe(true);
  act(() => root.unmount());
  root = createRoot(host);
  const unknown = show({ turns: null });
  expect(unknown.preview()).toBe("Waiting for the context preview from pi.");
  expect(unknown.slim().disabled).toBe(true);
  act(() => root.unmount());
  root = createRoot(host);
  const busy = show({ busy: true });
  expect(busy.slim().disabled).toBe(true);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Wait for the current run to finish before slimming the context.",
  );
});
