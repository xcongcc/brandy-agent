import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setLocale } from "../../lib/i18n";
import type { ProviderModel } from "../../mygo";
import { ProviderModelRow } from "./ProviderModelRow";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setLocale("en");
  vi.unstubAllGlobals();
});

function render(model: ProviderModel) {
  act(() =>
    root.render(
      createElement(ProviderModelRow, {
        model,
        busy: false,
        onChange: () => {},
        onRemove: () => {},
      }),
    ),
  );
}

const hint = () => host.querySelector("[data-context-window-hint]")?.textContent ?? null;

// pi assumes 128000 for a model without contextWindow (models-configuration.md).
it("warns that pi assumes 128,000 tokens when a model has no context window", () => {
  render({ id: "local", reasoning: false });
  expect(hint()).toContain("pi assumes 128,000 tokens");
  render({ id: "local", reasoning: false, contextWindow: 0 });
  expect(hint()).toContain("automatic compaction starts too late");
  render({ id: "local", reasoning: false, contextWindow: 16384 });
  expect(hint()).toBeNull();
});
