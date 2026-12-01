import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { Composer } from "./Composer";

vi.mock("../lib/api", () => ({
  api: { searchFiles: async () => [{ path: "package.json", name: "package.json" }] },
}));

async function withComposer(
  options: { draft?: string; sendOnEnter?: boolean; workspace?: string; disabled?: boolean },
  check: (
    input: HTMLTextAreaElement,
    onSubmit: () => void,
    container: HTMLElement,
  ) => void | Promise<void>,
) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const onSubmit = vi.fn();
  function Harness() {
    const [draft, setDraft] = useState(options.draft ?? "检查 api");
    return createElement(Composer, {
      draft,
      onDraft: setDraft,
      onSubmit,
      onStop: () => {},
      disabled: options.disabled ?? false,
      running: false,
      modelLabel: "Test model",
      commands: [{ name: "plan", source: "extension" }],
      sendOnEnter: options.sendOnEnter,
      workspace: options.workspace,
    });
  }
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    act(() => root.render(createElement(Harness)));
    const input = container.querySelector("textarea");
    if (!input) throw new Error("Composer did not render a textarea");
    await check(input, onSubmit, container);
  } finally {
    try {
      act(() => root.unmount());
    } finally {
      vi.unstubAllGlobals();
    }
  }
}

function pressEnter(input: HTMLTextAreaElement, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    keyCode: 13,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    input.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

const imeSignals = [
  { isComposing: true, keyCode: 13 },
  { isComposing: false, keyCode: 229 },
];

it.each(imeSignals)("leaves the IME confirmation to the browser (%j)", (signal) =>
  withComposer({}, (input, onSubmit) => {
    const prevented = pressEnter(input, signal);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(prevented).toBe(false);
    expect(input.value).toBe("检查 api");
    expect(pressEnter(input)).toBe(true);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  }),
);

describe.each([
  { query: "/pl", label: "/plan", result: "/plan ", workspace: undefined },
  { query: "@pack", label: "package.json", result: "@package.json ", workspace: "/project" },
])("with the $label suggestion", ({ query, label, result, workspace }) => {
  it.each(imeSignals)("only chooses the suggestion on an ordinary Enter (%j)", async (signal) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await withComposer({ draft: "", workspace }, async (input, onSubmit) => {
        act(() => {
          input.setRangeText(query, 0, 0, "end");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        if (workspace) await act(() => vi.advanceTimersByTimeAsync(100));
        expect(input.parentElement?.textContent).toContain(label);
        const prevented = pressEnter(input, signal);
        expect(input.value).toBe(query);
        expect(prevented).toBe(false);
        expect(onSubmit).not.toHaveBeenCalled();
        expect(pressEnter(input)).toBe(true);
        expect(input.value).toBe(result);
        expect(onSubmit).not.toHaveBeenCalled();
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

it("does not intercept Shift+Enter", () =>
  withComposer({}, (input, onSubmit) => {
    expect(pressEnter(input, { shiftKey: true })).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
  }));

it.each([{ metaKey: true }, { ctrlKey: true }])(
  "with Send on Enter off, only sends with the modifier (%j)",
  (modifier) =>
    withComposer({ sendOnEnter: false }, (input, onSubmit) => {
      expect(pressEnter(input)).toBe(false);
      expect(pressEnter(input, { ...modifier, isComposing: true })).toBe(false);
      expect(onSubmit).not.toHaveBeenCalled();
      expect(pressEnter(input, modifier)).toBe(true);
      expect(onSubmit).toHaveBeenCalledTimes(1);
    }),
);

describe("Composer while disabled", () => {
  it("disables the mention, attach, and plan buttons", async () => {
    await withComposer({ disabled: true }, (_input, _onSubmit, container) => {
      for (const name of ["Mention a project file", "Attach a file"]) {
        const button = container.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`);
        expect(button?.disabled, name).toBe(true);
      }
      const plan = [...container.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Plan"),
      );
      expect(plan?.disabled).toBe(true);
    });
  });
});
