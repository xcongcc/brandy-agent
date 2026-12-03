import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Combobox, MultiCombobox, type ComboboxOption } from "./combobox";

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const OPTIONS: ComboboxOption[] = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Beta" },
];

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function key(el: HTMLElement, init: KeyboardEventInit & { keyCode?: number }) {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    await frame();
  });
}

describe("Combobox", () => {
  it("does not select on the Enter that confirms an IME candidate", async () => {
    const onValueChange = vi.fn();
    function Host() {
      const [value, setValue] = useState<ComboboxOption | null>(OPTIONS[0]!);
      return createElement(Combobox, {
        value,
        options: OPTIONS,
        onValueChange: (next: ComboboxOption) => {
          setValue(next);
          onValueChange(next);
        },
        ariaLabel: "Provider",
        emptyLabel: "None",
      });
    }
    act(() => root.render(createElement(Host)));
    const input = host.querySelector<HTMLInputElement>("input[role=combobox]")!;
    act(() => input.focus());
    await key(input, { key: "ArrowDown" });
    await key(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBeTruthy();

    await key(input, { key: "Enter", isComposing: true });
    await key(input, { key: "Enter", keyCode: 229 });
    expect(onValueChange).not.toHaveBeenCalled();

    await key(input, { key: "Enter" });
    expect(onValueChange).toHaveBeenCalledTimes(1);
  });
});

describe("MultiCombobox", () => {
  function renderMulti(onValuesChange: (values: string[]) => void, options = OPTIONS, limit = 10) {
    function Host() {
      const [values, setValues] = useState<string[]>(["b"]);
      return createElement(MultiCombobox, {
        values,
        options,
        onValuesChange: (next: string[]) => {
          setValues(next);
          onValuesChange(next);
        },
        ariaLabel: "Models",
        emptyLabel: "None",
        limit,
        limitLabel: (shown: number, total: number) => `${shown} of ${total}`,
      });
    }
    act(() => root.render(createElement(Host)));
    return host.querySelector<HTMLInputElement>("input[role=combobox]")!;
  }

  it("toggles with Enter, keeps the values on Escape, and guards the IME Enter", async () => {
    const onValuesChange = vi.fn();
    const input = renderMulti(onValuesChange, [
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta", detail: "second" },
    ]);
    act(() => input.focus());
    await key(input, { key: "ArrowDown" });
    // Opening highlights the selected item; move up to the other one.
    await key(input, { key: "ArrowUp" });
    expect(document.querySelector("[data-highlighted]")?.textContent).toBe("Alpha");
    await key(input, { key: "Enter", isComposing: true });
    expect(onValuesChange).not.toHaveBeenCalled();
    await key(input, { key: "Enter" });
    expect(onValuesChange).toHaveBeenLastCalledWith(expect.arrayContaining(["a", "b"]));
    expect(input.getAttribute("aria-expanded")).toBe("true");
    await key(input, { key: "Escape" });
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(onValuesChange).toHaveBeenCalledTimes(1);
  });

  it("shows at most `limit` items and says how many matched", async () => {
    const input = renderMulti(() => {}, OPTIONS, 1);
    act(() => input.focus());
    await key(input, { key: "ArrowDown" });
    expect(document.querySelectorAll("[role=option]")).toHaveLength(1);
    const note = [...document.querySelectorAll("[role=status]")].find(
      // Base UI appends an invisible word joiner briefly so the first text is announced.
      (el) => el.textContent?.replace("\u2060", "") === "1 of 2",
    );
    expect(note?.getAttribute("aria-live")).toBe("polite");
  });

  it("filters on the label and the detail, as Combobox does", async () => {
    const input = renderMulti(() => {}, [
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta", detail: "second" },
    ]);
    await act(async () => {
      input.focus();
      input.setRangeText("SECOND", 0, input.value.length, "end");
      input.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
      await frame();
    });
    const shown = [...document.querySelectorAll("[role=option]")].map((el) => el.textContent);
    expect(shown).toEqual(["Betasecond"]);
  });
});
