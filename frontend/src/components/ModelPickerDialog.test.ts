import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { t } from "../lib/i18n";
import type { ChatSession } from "../store/chat";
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

  it("names its search field and filters the list as you type", () => {
    const model = (provider: string, id: string, name: string) =>
      ({ provider, id, name }) as NonNullable<ChatSession["models"]>[number];
    act(() =>
      root.render(
        createElement(ModelPickerDialog, {
          open: true,
          onOpenChange: () => {},
          session: {
            models: [model("openai", "gpt-5", "GPT-5"), model("anthropic", "opus", "Opus")],
            thinkingLevels: [],
          } as Partial<ChatSession> as ChatSession,
          onChooseModel: async () => {},
          onChooseThinking: async () => {},
          onToggleAutoCompaction: async () => {},
          onRefresh: async () => {},
        }),
      ),
    );
    const search = document.querySelector<HTMLInputElement>(
      `input[aria-label="${t("Search models…")}"]`,
    );
    expect(search?.dataset.slot).toBe("text-input");
    const names = () =>
      [...document.querySelectorAll("button .font-medium")].map((el) => el.textContent);
    expect(names()).toEqual(["GPT-5", "Opus"]);
    act(() => {
      search!.setRangeText("opu", 0, search!.value.length, "end");
      search!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(names()).toEqual(["Opus"]);
  });
});
