import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Combobox, type ComboboxOption } from "./combobox";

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
