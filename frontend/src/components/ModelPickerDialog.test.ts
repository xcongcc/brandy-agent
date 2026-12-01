import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { t } from "../lib/i18n";
import { ModelPickerDialog } from "./ModelPickerDialog";

vi.mock("../lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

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
  host.remove();
  vi.unstubAllGlobals();
});

describe("ModelPickerDialog", () => {
  it("disables Refresh while a refresh runs", async () => {
    let finish!: () => void;
    const onRefresh = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    act(() =>
      root.render(
        createElement(ModelPickerDialog, {
          open: true,
          onOpenChange: () => {},
          session: null,
          onChooseModel: async () => {},
          onChooseThinking: async () => {},
          onToggleAutoCompaction: async () => {},
          onRefresh,
        }),
      ),
    );
    const refresh = document.querySelector<HTMLButtonElement>(
      `[aria-label="${t("Refresh models")}"]`,
    )!;
    expect(refresh.disabled).toBe(false);

    act(() => refresh.click());
    expect(refresh.disabled).toBe(true);
    act(() => refresh.click());
    expect(onRefresh).toHaveBeenCalledTimes(1);

    await act(async () => finish());
    expect(refresh.disabled).toBe(false);
  });
});
