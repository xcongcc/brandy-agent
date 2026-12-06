import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import { pressWithMouse } from "../lib/test-press";
import type { Provider, ProviderInput } from "../mygo";
import { editProvider, PathForm, PiConfigPanel, ProviderForm } from "./PiConfigDialog";

const apiMocks = vi.hoisted(() => ({
  piConfigInspect: vi.fn(),
  piConfigModels: vi.fn(),
  piConfigSaveProvider: vi.fn(),
  piConfigRemoveProvider: vi.fn(),
  setPreferences: vi.fn(),
}));

vi.mock("../lib/api", () => ({ api: apiMocks }));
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
  setLocale("en");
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
      entryHash: "",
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
      // Base UI keeps an aria-hidden input beside the API field for form validation.
      (el) => el.type !== "checkbox" && !el.hidden && el.getAttribute("aria-hidden") !== "true",
    );
    expect(fields.length).toBe(9);
    const api = host.querySelector<HTMLInputElement>("input[role=combobox]")!;
    expect(api.getAttribute("aria-label")).toBe("API");
    for (const field of fields) {
      if (field !== api) expect(field.dataset.slot).toBe("text-input");
      const name = field.getAttribute("aria-label") ?? field.closest("label")?.textContent ?? "";
      expect(name, field.outerHTML).not.toBe("");
      expect(name).not.toBe(field.placeholder);
    }
  });

  function renderApiField(onChange: (input: ProviderInput) => void) {
    function Host() {
      const [input, setInput] = useState<ProviderInput>({
        id: "custom",
        create: true,
        name: "",
        api: "openai-completions",
        baseUrl: "",
        apiKey: "",
        clearKey: false,
        entryHash: "",
        models: [],
      });
      return createElement(ProviderForm, {
        input,
        isNew: true,
        storedKey: false,
        originalBaseUrl: "",
        busy: false,
        onChange: (next: ProviderInput) => {
          setInput(next);
          onChange(next);
        },
        onCancel: () => {},
        onSave: () => {},
      });
    }
    act(() => root.render(createElement(Host)));
    return host.querySelector<HTMLInputElement>("input[role=combobox]")!;
  }

  it("names the API field and its trigger", () => {
    const api = renderApiField(() => {});
    expect(api.getAttribute("aria-label")).toBe("API");
    expect(host.querySelector("button[aria-label=API]")).not.toBeNull();
  });

  it("takes a typed API name or a suggestion for the API field", async () => {
    const onChange = vi.fn();
    const api = renderApiField(onChange);
    await act(async () => {
      api.focus();
      api.setRangeText("my-gateway", 0, api.value.length, "end");
      api.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
    });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ api: "my-gateway" }));

    await pressWithMouse(host.querySelector<HTMLElement>("button[aria-label=API]")!);
    const option = [...document.querySelectorAll<HTMLElement>("[role=option]")].find(
      (el) => el.textContent === "anthropic-messages",
    )!;
    await pressWithMouse(option);
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ api: "anthropic-messages" }),
    );
    expect(api.value).toBe("anthropic-messages");
  });
});

describe("ProviderForm thinking levels", () => {
  const provider: Provider = {
    id: "lab",
    api: "openai-responses",
    baseUrl: "https://lab.example/v1",
    apiKeySet: false,
    entryHash: "hash-1",
    models: [
      {
        id: "deep",
        prevId: "deep",
        reasoning: true,
        input: ["text", "image"],
        thinkingLevelMap: { off: null, high: "reasoning_high", xhigh: "" },
        samplingParams: { temperature: 0.6 },
      },
      {
        id: "plain",
        prevId: "plain",
        reasoning: false,
        thinkingLevelMap: { low: "low" },
      },
    ],
  };

  function renderForm() {
    const saved: ProviderInput[] = [];
    let current = editProvider(provider);
    function Host() {
      const [input, setInput] = useState<ProviderInput>(current);
      return createElement(ProviderForm, {
        input,
        isNew: false,
        storedKey: false,
        originalBaseUrl: provider.baseUrl ?? "",
        loaded: provider.models,
        busy: false,
        onChange: (next: ProviderInput) => {
          current = next;
          setInput(next);
        },
        onCancel: () => {},
        onSave: () => saved.push(current),
      });
    }
    act(() => root.render(createElement(Host)));
    return saved;
  }

  const buttons = (text: string) =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].filter((b) =>
      b.textContent?.includes(text),
    );
  const saveButton = () => buttons("Save provider")[0]!;

  async function choose(label: string, option: string) {
    const trigger = host.querySelector<HTMLElement>(`button[aria-label="${label}"]`)!;
    await pressWithMouse(trigger);
    expect(trigger.getAttribute("aria-expanded"), `${label} should open`).toBe("true");
    const list = document.getElementById(trigger.getAttribute("aria-controls") ?? "");
    expect(list?.getAttribute("role"), `${label} should control a listbox`).toBe("listbox");
    const items = [...list!.querySelectorAll<HTMLElement>("[role=option]")].filter(
      (el) => el.textContent === option,
    );
    expect(items, `${label} should offer ${option} once`).toHaveLength(1);
    await pressWithMouse(items[0]!);
    expect(trigger.textContent?.trim(), `${label} should commit ${option}`).toBe(option);
  }

  async function openLevels(label = "Thinking levels") {
    await act(async () => buttons(label)[0]!.click());
  }

  it("builds the draft from editable fields and prevId only", () => {
    const draft = editProvider(provider);
    expect(draft.entryHash).toBe("hash-1");
    expect(draft.models[0]).toEqual({
      id: "deep",
      name: undefined,
      contextWindow: undefined,
      maxTokens: undefined,
      reasoning: true,
      input: ["text", "image"],
      thinkingLevelMap: { off: null, high: "reasoning_high", xhigh: "" },
      prevId: "deep",
    });
    expect(draft.models[0]).not.toHaveProperty("samplingParams");
    expect(draft.models[0]!.thinkingLevelMap).not.toBe(provider.models[0]!.thinkingLevelMap);
  });

  it("shows the editor only with Reasoning and keeps a map while it is off", () => {
    renderForm();
    expect(buttons("Thinking levels")).toHaveLength(1);
    expect(buttons("Thinking levels")[0]!.textContent).toContain(
      "minimal · low · medium · high · xhigh",
    );
    expect(host.textContent).toContain(
      "Thinking levels are ignored while Reasoning is off and stay in models.json.",
    );
  });

  it("toggles image input on and off and saves it", async () => {
    const saved = renderForm();
    const boxes = [
      ...host.querySelectorAll<HTMLElement>('[role=checkbox][aria-label="Image input"]'),
    ];
    expect(boxes).toHaveLength(2);
    expect(boxes[0]!.getAttribute("aria-checked")).toBe("true");
    expect(boxes[1]!.getAttribute("aria-checked")).toBe("false");
    await pressWithMouse(boxes[0]!);
    await pressWithMouse(boxes[1]!);
    act(() => saveButton().click());
    expect(saved[0]!.models[0]!.input).toEqual(["text"]);
    expect(saved[0]!.models[1]!.input).toEqual(["text", "image"]);
  });

  it("leaves an unset field unset after toggling image on and off", async () => {
    const saved = renderForm();
    const box = host.querySelectorAll<HTMLElement>('[role=checkbox][aria-label="Image input"]')[1]!;
    await pressWithMouse(box);
    await pressWithMouse(box);
    act(() => saveButton().click());
    expect(saved[0]!.models[1]!.input).toBeUndefined();
  });

  it("shows sampling parameters read-only", () => {
    renderForm();
    const pre = host.querySelector("pre")!;
    expect(JSON.parse(pre.textContent!)).toEqual({ temperature: 0.6 });
    expect(host.textContent).toContain(
      "Applies only to OpenAI-compatible APIs. Edit models.json to change it.",
    );
  });

  it("labels a hidden off level as thinking that can't be turned off", async () => {
    renderForm();
    await openLevels();
    const off = host.querySelector<HTMLElement>('button[aria-label="off thinking level"]')!;
    expect(off.textContent).toContain("Can't turn off");
    expect(host.textContent).toContain("Thinking can't be turned off for this model.");
  });

  it("sets a value and saves it with prevId and without read-only fields", async () => {
    const saved = renderForm();
    await openLevels();
    await choose("low thinking level", "Custom value");
    expect(saveButton().disabled).toBe(true);
    expect(host.textContent).toContain("Enter the provider's value.");
    type(
      host.querySelector<HTMLInputElement>(
        'input[aria-label="Value sent to the provider for low"]',
      )!,
      "reasoning_low",
    );
    await choose("medium thinking level", "Hidden");
    expect(saveButton().disabled).toBe(false);
    act(() => saveButton().click());
    const deep = saved[0]!.models[0]!;
    expect(deep.prevId).toBe("deep");
    expect(deep.thinkingLevelMap).toEqual({
      off: null,
      high: "reasoning_high",
      xhigh: "",
      low: "reasoning_low",
      medium: null,
    });
    expect(deep).not.toHaveProperty("samplingParams");
    expect(saved[0]!.entryHash).toBe("hash-1");
  });

  it("blocks Save when max is turned on without a value, not for a value already in the file", async () => {
    renderForm();
    await openLevels();
    // xhigh is "" in models.json: shown as On, not flagged.
    expect(
      host.querySelector<HTMLElement>('button[aria-label="xhigh thinking level"]')!.textContent,
    ).toContain("On");
    expect(saveButton().disabled).toBe(false);
    await choose("max thinking level", "On");
    expect(saveButton().disabled).toBe(true);
    await choose("max thinking level", "Off");
    expect(saveButton().disabled).toBe(false);
  });

  it("warns when every level is hidden", async () => {
    renderForm();
    await openLevels();
    for (const level of ["minimal", "low", "medium", "high"]) {
      await choose(`${level} thinking level`, "Hidden");
    }
    await choose("xhigh thinking level", "Off");
    expect(host.textContent).toContain(
      "Every level is hidden, so pi has no thinking level to offer for this model.",
    );
    expect(buttons("Thinking levels")[0]!.textContent).toContain("No level is offered");
  });

  it("shows the editor in Chinese", async () => {
    setLocale("zh");
    renderForm();
    await openLevels("思考级别");
    expect(buttons("思考级别")).toHaveLength(1);
    expect(host.textContent).toContain("不可关闭");
    expect(host.textContent).toContain("采样参数");
    expect(host.textContent).toContain("推理关闭时思考级别不生效");
  });
});

describe("PiConfigPanel provider refresh notifications", () => {
  it("notifies when saving or removing a provider succeeds", async () => {
    const provider: Provider = {
      id: "lab",
      api: "openai-completions",
      baseUrl: "https://lab.example/v1",
      apiKeySet: true,
      entryHash: "hash-1",
      models: [{ id: "m1", prevId: "m1", name: "M1", reasoning: false }],
    };
    apiMocks.piConfigInspect.mockResolvedValue({
      agentDir: "/home/user/.brandy-agent/agent",
      defaults: { provider: "", model: "", thinking: "" },
      providers: [provider],
      skills: [],
      extensions: [],
      packages: [],
      mcp: [],
      userMcp: [],
      trusted: false,
      warnings: [],
      fingerprint: "fp-1",
    });
    apiMocks.piConfigModels.mockResolvedValue([]);
    apiMocks.piConfigSaveProvider.mockResolvedValue(undefined);
    apiMocks.piConfigRemoveProvider.mockResolvedValue(undefined);
    apiMocks.setPreferences.mockResolvedValue(undefined);

    const onProvidersChanged = vi.fn();
    await act(async () => {
      root.render(
        createElement(PiConfigPanel, {
          confirmedHash: "fp-1",
          onConfirmed: () => {},
          onProvidersChanged,
        }),
      );
    });

    const button = (text: string) =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes(text),
      )!;

    await act(async () => button("Edit").click());
    await act(async () => button("Save provider").click());
    expect(apiMocks.piConfigSaveProvider).toHaveBeenCalledTimes(1);
    expect(onProvidersChanged).toHaveBeenCalledTimes(1);

    await act(async () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="Remove lab"]')!.click(),
    );
    const confirmRemove = [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
      (b) => b.textContent?.trim() === "Remove",
    );
    await act(async () => confirmRemove.at(-1)!.click());
    expect(apiMocks.piConfigRemoveProvider).toHaveBeenCalledWith("lab");
    expect(onProvidersChanged).toHaveBeenCalledTimes(2);
  });
});
