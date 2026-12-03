import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pressWithMouse } from "../lib/test-press";
import type { ListModelsRequest, ListModelsResult, ProviderInput } from "../mygo";
import { ProviderForm } from "./PiConfigDialog";
import { ProviderModelFetch } from "./ProviderModelFetch";

const mocks = vi.hoisted(() => ({
  listModels: vi.fn<(req: ListModelsRequest, signal: AbortSignal) => Promise<ListModelsResult>>(),
  saveProvider: vi.fn(),
  setDefaults: vi.fn(),
}));
vi.mock("../lib/api", () => ({
  api: {
    piConfigListModels: mocks.listModels,
    piConfigSaveProvider: mocks.saveProvider,
    piConfigSetDefaults: mocks.setDefaults,
  },
}));
vi.mock("../lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

type Call = {
  req: ListModelsRequest;
  signal: AbortSignal;
  resolve: (result: ListModelsResult) => void;
  reject: (reason: unknown) => void;
};

let host: HTMLDivElement;
let root: Root;
let calls: Call[];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  calls = [];
  mocks.listModels.mockImplementation(
    (req, signal) =>
      new Promise<ListModelsResult>((resolve, reject) => {
        calls.push({ req, signal, resolve, reject });
      }),
  );
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const SECRET = "sk-typed-secret-123";

function draft(next: Partial<ProviderInput> = {}): ProviderInput {
  return {
    id: "",
    create: true,
    name: "",
    api: "openai-completions",
    baseUrl: "https://gw.example/v1",
    apiKey: "",
    clearKey: false,
    entryHash: "",
    models: [],
    ...next,
  };
}

let latest: ProviderInput;
let setDraft: (next: ProviderInput) => void;

function renderForm(initial: ProviderInput, opts: { storedKey?: boolean; busy?: boolean } = {}) {
  latest = initial;
  function Host() {
    const [input, setInput] = useState(initial);
    setDraft = (next) => {
      latest = next;
      setInput(next);
    };
    return createElement(ProviderForm, {
      input,
      isNew: initial.create,
      storedKey: opts.storedKey ?? false,
      originalBaseUrl: initial.create ? "" : initial.baseUrl,
      busy: opts.busy ?? false,
      onChange: setDraft,
      onCancel: () => {},
      onSave: () => {},
    });
  }
  act(() => root.render(createElement(Host)));
}

const buttonNamed = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === name);

async function fetchModels() {
  await act(async () => buttonNamed("Fetch models")!.click());
}

async function answer(result: Partial<ListModelsResult>, call = calls.at(-1)!) {
  await act(async () => {
    call.resolve({ models: [], ...result });
    await Promise.resolve();
  });
}

const options = () => [...document.querySelectorAll<HTMLElement>("[role=option]")];
const option = (id: string) => options().find((el) => el.textContent?.startsWith(id))!;
const picker = () => host.querySelector<HTMLInputElement>("input[aria-label='Fetched models']");
const status = () => host.querySelector("[role=status]")?.textContent ?? "";

function edit(next: Partial<ProviderInput>) {
  act(() => setDraft({ ...latest, ...next }));
}

describe("ProviderModelFetch", () => {
  it("fetches with the draft, then picks IDs into the draft and keeps typed ones", async () => {
    renderForm(draft({ apiKey: SECRET, models: [{ id: "manual", name: "", reasoning: true }] }));
    await fetchModels();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.req).toEqual({
      providerId: "",
      create: true,
      api: "openai-completions",
      baseUrl: "https://gw.example/v1",
      apiKey: SECRET,
      clearKey: false,
    });
    expect(host.textContent).toContain("Fetching models…");
    expect(buttonNamed("Cancel fetch")).toBeDefined();

    await answer({ models: [{ id: "a-1" }, { id: "b-2" }, { id: "c-3" }] });
    expect(picker()).not.toBeNull();
    // The list opens with its search field focused, so typing searches.
    expect(document.activeElement).toBe(picker());
    expect(picker()!.getAttribute("aria-expanded")).toBe("true");
    expect(status()).toContain("3 models found · 0 added");
    expect(options().map((el) => el.textContent)).toEqual(["a-1", "b-2", "c-3"]);

    await pressWithMouse(option("a-1"));
    await pressWithMouse(option("c-3"));
    expect(latest.models.map((m) => m.id)).toEqual(["manual", "a-1", "c-3"]);
    expect(latest.models[0]!.reasoning).toBe(true);
    expect(status()).toContain("3 models found · 2 added");

    // Deselecting removes only that row.
    await pressWithMouse(option("a-1"));
    expect(latest.models.map((m) => m.id)).toEqual(["manual", "c-3"]);

    expect(mocks.saveProvider).not.toHaveBeenCalled();
    expect(mocks.setDefaults).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it("fills the name from the listed name and searches label and name", async () => {
    renderForm(draft({ api: "anthropic-messages", baseUrl: "https://api.anthropic.com" }));
    await fetchModels();
    await answer({
      models: [
        { id: "claude-opus-4-1", name: "Claude Opus 4.1" },
        { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
      ],
    });
    const search = picker()!;
    await act(async () => {
      search.setRangeText("sonnet", 0, search.value.length, "end");
      search.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
    });
    expect(options().map((el) => el.textContent)).toEqual(["claude-sonnet-4-5Claude Sonnet 4.5"]);
    await pressWithMouse(option("claude-sonnet-4-5"));
    expect(latest.models).toEqual([
      { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", reasoning: false },
    ]);
  });

  it.each([
    ["base URL", { baseUrl: "https://other.example/v1" }],
    ["key", { apiKey: "other" }],
    ["API", { api: "openai-responses" }],
    ["clear key", { clearKey: true }],
  ] as const)("drops the list and aborts the call when the %s changes", async (_, change) => {
    renderForm(draft());
    await fetchModels();
    await answer({ models: [{ id: "a-1" }] });
    expect(picker()).not.toBeNull();
    edit(change);
    expect(picker()).toBeNull();
    expect(status()).toBe("");

    await fetchModels();
    const pending = calls.at(-1)!;
    edit({ ...change, baseUrl: "https://third.example/v1" });
    expect(pending.signal.aborted).toBe(true);
    expect(host.textContent).not.toContain("Fetching models…");
    // A late answer to the aborted call is ignored.
    await answer({ models: [{ id: "late" }] }, pending);
    expect(picker()).toBeNull();
  });

  it("keeps the list while the id of a new provider is typed", async () => {
    renderForm(draft());
    await fetchModels();
    await answer({ models: [{ id: "a-1" }] });
    edit({ id: "my-gateway", name: "My gateway" });
    expect(picker()).not.toBeNull();
  });

  it("sends an empty key for a stored key and the id of an existing provider", async () => {
    renderForm(draft({ id: "gw", create: false }), { storedKey: true });
    await fetchModels();
    expect(calls[0]!.req).toMatchObject({ providerId: "gw", create: false, apiKey: "" });
  });

  it("cancels a fetch on request", async () => {
    renderForm(draft());
    await fetchModels();
    await act(async () => buttonNamed("Cancel fetch")!.click());
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(buttonNamed("Fetch models")).toBeDefined();
  });

  it.each([
    [
      { problem: "unauthorized", status: 401, detail: "bad key" },
      "The provider rejected the key (HTTP 401).",
    ],
    [{ problem: "missing_env", detail: "GW_KEY" }, "The environment variable GW_KEY is not set"],
    [{ problem: "empty" }, "The provider returned no models."],
    [{ problem: "unsupported_api" }, "Listing models isn't supported for this API type."],
    [
      { problem: "not_found", status: 404, hint: "anthropic_v1" },
      "address (HTTP 404). Anthropic base URLs usually end without /v1.",
    ],
    [{ problem: "something_new" }, "something_new"],
  ] as const)("shows a problem with the manual fallback: %o", async (result, message) => {
    renderForm(draft());
    await fetchModels();
    await answer(result);
    expect(status()).toContain(message);
    expect(status()).toContain("You can still add models by hand.");
    if ("detail" in result && result.problem !== "missing_env") {
      expect(status()).toContain(result.detail);
    }
    expect(picker()).toBeNull();
    await act(async () => buttonNamed("Add model")!.click());
    expect(latest.models).toHaveLength(1);
  });

  it("shows a generic message when the call fails", async () => {
    renderForm(draft());
    await fetchModels();
    await act(async () => {
      calls[0]!.reject(new Error("boom"));
      await Promise.resolve();
    });
    expect(status()).toContain("Couldn't fetch models.");
    expect(status()).toContain("You can still add models by hand.");
    expect(status()).not.toContain("boom");
  });

  it("notes a truncated list and refuses picks beyond 500 models", async () => {
    const many = Array.from({ length: 500 }, (_, i) => ({
      id: `m${i}`,
      name: "",
      reasoning: false,
    }));
    // The heading alone: 500 full model rows would only slow the test down.
    latest = draft({ models: many });
    function Host() {
      const [input, setInput] = useState(latest);
      return createElement(ProviderModelFetch, {
        input,
        busy: false,
        onModelsChange: (models) => {
          latest = { ...input, models };
          setInput(latest);
        },
      });
    }
    act(() => root.render(createElement(Host)));
    await fetchModels();
    await answer({ models: [{ id: "extra" }, { id: "m0" }], truncated: true });
    expect(status()).toContain("Showing the first 2 models.");
    await pressWithMouse(option("extra"));
    expect(latest.models).toHaveLength(500);
    expect(status()).toContain("A provider can have at most 500 models.");
    // Removing still works at the cap.
    await pressWithMouse(option("m0"));
    expect(latest.models).toHaveLength(499);
  });

  it("limits the list and says how many matched", async () => {
    renderForm(draft());
    await fetchModels();
    await answer({ models: Array.from({ length: 450 }, (_, i) => ({ id: `model-${i}` })) });
    expect(options()).toHaveLength(200);
    expect(document.body.textContent).toContain(
      "Showing 200 of 450 matches. Type to narrow the list.",
    );
  });

  it.each([
    ["no base URL", { baseUrl: " " }, false, "Enter a base URL to fetch models."],
    ["a save", {}, true, "Wait until the provider is saved."],
  ] as const)(
    "keeps the button focusable with a reason while waiting for %s",
    async (_, change, busy, reason) => {
      renderForm(draft(change), { busy });
      const button = buttonNamed("Fetch models")!;
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.disabled).toBe(false);
      await act(async () => button.click());
      expect(calls).toHaveLength(0);
      await act(async () => {
        button.dispatchEvent(new FocusEvent("focus"));
        button.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      });
      expect(document.body.textContent).toContain(reason);
    },
  );

  it("aborts the call when the form closes", async () => {
    renderForm(draft());
    await fetchModels();
    act(() => root.render(createElement("div")));
    expect(calls[0]!.signal.aborted).toBe(true);
  });
});
