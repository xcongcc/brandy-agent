import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pressWithMouse } from "../../lib/test-press";
import { Autocomplete } from "./autocomplete";
import * as Dialog from "./dialog-compat";

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const SUGGESTIONS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-vertex",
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

function Field({ initial, onChange }: { initial: string; onChange: (value: string) => void }) {
  const [value, setValue] = useState(initial);
  return createElement(Autocomplete, {
    value,
    suggestions: SUGGESTIONS,
    onValueChange: (next: string) => {
      setValue(next);
      onChange(next);
    },
    ariaLabel: "API",
  });
}

function renderField(initial = "") {
  const onChange = vi.fn();
  act(() => root.render(createElement(Field, { initial, onChange })));
  return { input: host.querySelector<HTMLInputElement>("input[role=combobox]")!, onChange };
}

function renderInDialog(initial = "") {
  const onOpenChange = vi.fn();
  function Host() {
    const [open, setOpen] = useState(true);
    const [value, setValue] = useState(initial);
    return createElement(
      Dialog.Root,
      {
        open,
        onOpenChange: (next: boolean) => {
          setOpen(next);
          onOpenChange(next);
        },
      },
      createElement(
        Dialog.Portal,
        null,
        createElement(
          Dialog.Content,
          null,
          createElement(Dialog.Title, null, "Provider"),
          createElement(Autocomplete, {
            value,
            suggestions: SUGGESTIONS,
            onValueChange: setValue,
            ariaLabel: "API",
          }),
        ),
      ),
    );
  }
  act(() => root.render(createElement(Host)));
  return {
    input: document.querySelector<HTMLInputElement>("input[role=combobox]")!,
    onOpenChange,
  };
}

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function key(el: HTMLElement, init: KeyboardEventInit & { keyCode?: number }) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  await act(async () => {
    el.dispatchEvent(event);
    await frame();
  });
  return event;
}

async function typeText(input: HTMLInputElement, text: string) {
  await act(async () => {
    input.focus();
    input.setRangeText(text, 0, input.value.length, "end");
    input.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
    await frame();
  });
}

/** jsdom has no default Tab action, so move focus to the next control by hand. */
async function tabAway(input: HTMLInputElement) {
  const next = document.createElement("button");
  host.append(next);
  await key(input, { key: "Tab" });
  await act(async () => {
    next.focus();
    await frame();
  });
}

function options() {
  return [...document.querySelectorAll<HTMLElement>("[role=option]")].map((el) => el.textContent);
}

function listbox() {
  return document.querySelector<HTMLElement>("[role=listbox]");
}

describe("Autocomplete", () => {
  it("exposes the combobox pattern and keeps focus in the input while navigating", async () => {
    const { input } = renderField();
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
    expect(input.getAttribute("aria-label")).toBe("API");
    act(() => input.focus());

    await key(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(input.getAttribute("aria-controls")).toBe(listbox()!.id);
    expect(document.querySelectorAll("[role=option]").length).toBe(SUGGESTIONS.length);

    await key(input, { key: "ArrowDown" });
    const active = input.getAttribute("aria-activedescendant");
    expect(active).toBeTruthy();
    expect(document.getElementById(active!)?.getAttribute("role")).toBe("option");
    expect(document.activeElement).toBe(input);
  });

  it("shows every suggestion when opened, even when the value matches one", async () => {
    const { input } = renderField("openai-responses");
    act(() => input.focus());
    await key(input, { key: "ArrowDown" });
    expect(options()).toEqual(SUGGESTIONS);
    await key(input, { key: "Escape" });
    expect(listbox()).toBeNull();

    await pressWithMouse(host.querySelector<HTMLElement>("button[aria-label=API]")!);
    expect(options()).toEqual(SUGGESTIONS);
    expect(input.value).toBe("openai-responses");
  });

  it("filters while typing and hides the list when nothing matches", async () => {
    const { input } = renderField();
    await typeText(input, "OpenAI");
    expect(options()).toEqual(["openai-completions", "openai-responses"]);

    await typeText(input, "my-custom-api");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(listbox()).toBeNull();

    await typeText(input, "vertex");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(options()).toEqual(["google-vertex"]);
  });

  it("does not open the list when text with no match is replaced without typing", async () => {
    const { input } = renderField();
    await typeText(input, "my-custom-api");
    await act(async () => {
      input.setRangeText("openai", 0, input.value.length, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await frame();
    });
    expect(listbox()).toBeNull();

    // The same after the list was open before the text stopped matching.
    await typeText(input, "google");
    expect(listbox()).not.toBeNull();
    await typeText(input, "my-custom-api");
    // An input event without inputType is how autofill arrives; Base UI does not open for it.
    await act(async () => {
      input.setRangeText("openai", 0, input.value.length, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await frame();
    });
    expect(input.value).toBe("openai");
    expect(listbox()).toBeNull();
  });

  it("keeps a custom value on Enter instead of picking a suggestion", async () => {
    const { input, onChange } = renderField();
    await typeText(input, "my-custom-api");
    await key(input, { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith("my-custom-api");
    expect(input.value).toBe("my-custom-api");

    await typeText(input, "open");
    await key(input, { key: "Enter" });
    expect(input.value).toBe("open");
  });

  it("commits the highlighted suggestion on Enter and closes", async () => {
    const { input, onChange } = renderField();
    act(() => input.focus());
    await key(input, { key: "ArrowDown" });
    await key(input, { key: "ArrowDown" });
    await key(input, { key: "ArrowDown" });
    await key(input, { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith("openai-responses");
    expect(input.value).toBe("openai-responses");
    expect(input.getAttribute("aria-expanded")).toBe("false");
  });

  it("commits a clicked suggestion, closes, and keeps focus in the input", async () => {
    const { input, onChange } = renderField();
    act(() => input.focus());
    await key(input, { key: "ArrowDown" });
    const option = [...document.querySelectorAll<HTMLElement>("[role=option]")].find(
      (el) => el.textContent === "anthropic-messages",
    )!;
    await pressWithMouse(option);
    await act(frame);
    expect(onChange).toHaveBeenLastCalledWith("anthropic-messages");
    expect(input.value).toBe("anthropic-messages");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(input);
  });

  it("does not commit the highlighted suggestion on Tab", async () => {
    const { input, onChange } = renderField("custom");
    act(() => input.focus());
    await key(input, { key: "ArrowDown" });
    await key(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBeTruthy();
    await tabAway(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe("custom");
    expect(input.getAttribute("aria-expanded")).toBe("false");
  });

  it("does not reopen the list after Tab away from text with no match", async () => {
    const { input } = renderField();
    await typeText(input, "my-custom-api");
    await tabAway(input);
    expect(input.value).toBe("my-custom-api");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(listbox()).toBeNull();
  });

  it("closes the open list on Escape without clearing or bubbling", async () => {
    const { input } = renderField();
    const outside = vi.fn();
    document.body.addEventListener("keydown", outside);
    await typeText(input, "openai");
    expect(listbox()).not.toBeNull();
    await key(input, { key: "Escape" });
    document.body.removeEventListener("keydown", outside);
    expect(listbox()).toBeNull();
    expect(input.value).toBe("openai");
    expect(outside).not.toHaveBeenCalled();
  });

  it("keeps the text on Escape with the list closed and lets the key bubble", async () => {
    const { input, onChange } = renderField("openai-responses");
    const outside = vi.fn();
    document.body.addEventListener("keydown", outside);
    act(() => input.focus());
    await key(input, { key: "Escape" });
    document.body.removeEventListener("keydown", outside);
    expect(input.value).toBe("openai-responses");
    expect(onChange).not.toHaveBeenCalled();
    expect(outside).toHaveBeenCalledTimes(1);
  });

  it("does not open the list on Escape after text with no match", async () => {
    const { input } = renderField();
    await typeText(input, "my-custom-api");
    await key(input, { key: "Escape" });
    expect(input.value).toBe("my-custom-api");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(listbox()).toBeNull();
  });

  it("inside a dialog, the first Escape closes the list and the second the dialog", async () => {
    const { input, onOpenChange } = renderInDialog("openai-responses");
    act(() => input.focus());
    await key(input, { key: "ArrowDown" });
    expect(listbox()).not.toBeNull();
    await key(input, { key: "Escape" });
    expect(listbox()).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
    await key(input, { key: "Escape" });
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(input.value).toBe("openai-responses");
  });

  it("inside a dialog, Escape after text with no match closes the dialog without a list", async () => {
    const { input, onOpenChange } = renderInDialog();
    await typeText(input, "my-custom-api");
    expect(listbox()).toBeNull();
    await key(input, { key: "Escape" });
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(listbox()).toBeNull();
    expect(input.value).toBe("my-custom-api");
  });

  it("does not commit on the Enter that confirms an IME candidate", async () => {
    const { input, onChange } = renderField("custom");
    act(() => input.focus());
    await key(input, { key: "ArrowDown" });
    await key(input, { key: "ArrowDown" });
    await key(input, { key: "Enter", isComposing: true });
    await key(input, { key: "Enter", keyCode: 229 });
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe("custom");
    expect(listbox()).not.toBeNull();
  });
});
