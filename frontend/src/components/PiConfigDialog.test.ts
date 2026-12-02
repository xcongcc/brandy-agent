import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProviderInput } from "../mygo";
import { PathForm, ProviderForm } from "./PiConfigDialog";

vi.mock("../lib/api", () => ({ api: {} }));
vi.mock("../lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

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

function type(input: HTMLInputElement, value: string) {
  act(() => {
    input.setRangeText(value, 0, input.value.length, "end");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function enter(input: HTMLInputElement, init: KeyboardEventInit & { keyCode?: number } = {}) {
  act(() => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
    );
  });
}

describe("PathForm", () => {
  function renderPathForm(onAdd: () => void) {
    function Host() {
      const [value, setValue] = useState("");
      return createElement(PathForm, {
        value,
        onChange: setValue,
        label: "Skill path",
        placeholder: "Path to a skill file or folder",
        button: "Add skill path",
        busy: false,
        onAdd,
      });
    }
    act(() => root.render(createElement(Host)));
    return host.querySelector<HTMLInputElement>("input")!;
  }

  it("adds on Enter but not on the Enter that confirms an IME candidate", () => {
    const onAdd = vi.fn();
    const input = renderPathForm(onAdd);
    expect(input.dataset.slot).toBe("text-input");
    expect(input.getAttribute("aria-label")).toBe("Skill path");
    const long = `~/skills/${"深い/".repeat(40)}review`;
    type(input, long);
    expect(input.value).toBe(long);
    enter(input, { isComposing: true });
    enter(input, { keyCode: 229 });
    expect(onAdd).not.toHaveBeenCalled();
    enter(input);
    expect(onAdd).toHaveBeenCalledTimes(1);
  });
});

describe("ProviderForm", () => {
  it("names every text field apart from its placeholder, model rows included", () => {
    const input: ProviderInput = {
      id: "",
      create: true,
      name: "",
      api: "openai-completions",
      baseUrl: "",
      apiKey: "",
      clearKey: false,
      models: [{ id: "", name: "", reasoning: false } as ProviderInput["models"][number]],
    };
    act(() =>
      root.render(
        createElement(ProviderForm, {
          input,
          isNew: true,
          storedKey: false,
          originalBaseUrl: "",
          busy: false,
          onChange: () => {},
          onCancel: () => {},
          onSave: () => {},
        }),
      ),
    );
    const fields = [...host.querySelectorAll<HTMLInputElement>("input")].filter(
      (el) => el.type !== "checkbox" && !el.hidden,
    );
    expect(fields.length).toBe(9);
    for (const field of fields) {
      expect(field.dataset.slot).toBe("text-input");
      const name = field.getAttribute("aria-label") ?? field.closest("label")?.textContent ?? "";
      expect(name, field.outerHTML).not.toBe("");
      expect(name).not.toBe(field.placeholder);
    }
  });
});
