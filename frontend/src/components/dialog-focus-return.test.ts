import userEvent from "@testing-library/user-event";
import { act, createElement, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { frontendSources } from "../lib/source-files";
import type { ExtensionDialog } from "../lib/pi-types";
import { CommandPalette } from "./CommandPalette";
import { CompactFocusDialog } from "./CompactFocusDialog";
import { DialogDockBoundary } from "./DialogDock";
import { ModelPickerDialog } from "./ModelPickerDialog";
import { RenameDialog } from "./RenameDialog";

vi.mock("../lib/api", () => ({ api: { searchSessions: async () => [] } }));
vi.mock("../lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

let host: HTMLDivElement;
let root: Root;
let composer: HTMLTextAreaElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  composer = document.createElement("textarea");
  host = document.createElement("div");
  document.body.append(composer, host);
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

type Props = Record<string, unknown>;

// Each dialog with the props it needs; `open` and `onOpenChange` come from the test.
const dialogs: Array<[string, FunctionComponent<Props>, Record<string, unknown>]> = [
  [
    "CommandPalette",
    CommandPalette as unknown as FunctionComponent<Props>,
    { actions: [], onOpenSession: () => {} },
  ],
  [
    "ModelPickerDialog",
    ModelPickerDialog as unknown as FunctionComponent<Props>,
    {
      session: null,
      loginSupported: true,
      onConnect: () => {},
      onChooseModel: async () => {},
      onChooseThinking: async () => {},
      onToggleAutoCompaction: async () => {},
      onRefresh: async () => {},
    },
  ],
  [
    "RenameDialog",
    RenameDialog as unknown as FunctionComponent<Props>,
    { initial: "", placeholder: "", onSave: async () => {} },
  ],
  [
    "CompactFocusDialog",
    CompactFocusDialog as unknown as FunctionComponent<Props>,
    { onCompact: () => {} },
  ],
];

describe("a dialog opened from the composer", () => {
  it.each(dialogs)("%s focuses its field and returns focus on Esc", async (_, component, props) => {
    const render = (open: boolean) =>
      act(() => root.render(createElement(component, { ...props, open, onOpenChange: setOpen })));
    const setOpen = (open: boolean) => render(open);
    composer.focus();
    render(true);
    await frames(2);
    const field = document.querySelector('[role="dialog"] :is(input, textarea)');
    expect(document.activeElement).toBe(field);
    await act(() => userEvent.keyboard("{Escape}"));
    await frames(3);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(composer);
  });
});

it("closes the palette with one Esc while it has a query and a highlighted row", async () => {
  const onOpenChange = vi.fn((open: boolean) => render(open));
  const render = (open: boolean) =>
    act(() =>
      root.render(
        createElement(CommandPalette, {
          open,
          onOpenChange,
          actions: [{ id: "new", label: "New chat", group: "Session", run: () => {} }],
        }),
      ),
    );
  composer.focus();
  render(true);
  await frames(2);
  await act(() => userEvent.keyboard("ne{ArrowDown}"));
  expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value).toBe("ne");
  await act(() => userEvent.keyboard("{Escape}"));
  await frames(3);
  expect(onOpenChange).toHaveBeenCalled();
  expect(onOpenChange.mock.calls.every(([open]) => open === false)).toBe(true);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(composer);
});

describe("a request that arrives while a dialog is open", () => {
  const request = {
    type: "extension_ui_request",
    id: "d1",
    method: "select",
    title: `brandy-agent:approval\n${JSON.stringify({ tool: "bash", command: "ls", risks: [], floor: [] })}`,
    options: ["Allow once", "Deny"],
  } as ExtensionDialog;

  // The dialog and the dock slot side by side, the way App renders them.
  async function arriveDuringDialog() {
    const render = (open: boolean, withRequest: boolean) =>
      act(() =>
        root.render(
          createElement(
            "div",
            null,
            createElement(RenameDialog, {
              open,
              onOpenChange: (next: boolean) => render(next, withRequest),
              initial: "",
              placeholder: "",
              onSave: async () => {},
            }),
            createElement(
              "div",
              { "data-dock-slot": "" },
              withRequest
                ? createElement(DialogDockBoundary, {
                    dialog: request,
                    pending: 1,
                    onRespond: () => {},
                  })
                : null,
            ),
          ),
        ),
      );
    render(true, false);
    await frames(2);
    expect(document.activeElement).toBe(document.querySelector('[role="dialog"] input'));
    render(true, true);
    // The dialog holds focus, so the request does not take it yet.
    expect(document.activeElement).toBe(document.querySelector('[role="dialog"] input'));
    await act(() => userEvent.keyboard("{Escape}"));
    await frames(3);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  }

  it("takes focus when the dialog closes and its opener was nothing", async () => {
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    await arriveDuringDialog();
    expect(document.activeElement).toBe(document.querySelector("[data-dock-request]"));
  });

  it("leaves focus on the composer that opened the dialog", async () => {
    composer.focus();
    await arriveDuringDialog();
    expect(document.activeElement).toBe(composer);
  });
});

describe("source guard", () => {
  it("uses initialFocus, not autoFocus, inside a Base UI dialog (P-092)", () => {
    const offenders = Object.entries(frontendSources())
      .filter(([, text]) => /<DialogSurface\b/.test(text) && /\bautoFocus\b/.test(text))
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });
});
