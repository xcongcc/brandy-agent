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
          session: { appId: "live", models: [], thinkingLevels: [] } as unknown as ChatSession,
          loginSupported: true,
          onConnect: vi.fn(),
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
    expect(document.body.textContent).toContain(
      t("No models to display. Connect or configure a provider, then try refreshing."),
    );
    expect(document.body.textContent).not.toContain(t("No models match your search."));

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
            appId: "live",
            models: [model("openai", "gpt-5", "GPT-5"), model("anthropic", "opus", "Opus")],
            thinkingLevels: [],
          } as Partial<ChatSession> as ChatSession,
          loginSupported: true,
          onConnect: vi.fn(),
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
    act(() => {
      search!.setRangeText("unknown", 0, search!.value.length, "end");
      search!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.body.textContent).toContain(t("No models match your search."));
    expect(document.body.textContent).not.toContain(t("Connect a provider"));
  });

  it.each([
    null,
    {
      models: [],
      thinkingLevels: ["off", "high"],
      model: { reasoning: true },
    } as unknown as ChatSession,
  ])("offers connection without pretending to query models for an unstarted session", (session) => {
    const onRefresh = vi.fn(async () => {});
    const onConnect = vi.fn();
    const onToggleAutoCompaction = vi.fn(async () => {});
    const onChooseThinking = vi.fn(async () => {});
    act(() =>
      root.render(
        createElement(ModelPickerDialog, {
          open: true,
          session,
          loginSupported: true,
          onConnect,
          onRefresh,
          onOpenChange: () => {},
          onChooseModel: async () => {},
          onChooseThinking,
          onToggleAutoCompaction,
        }),
      ),
    );
    expect(document.body.textContent).toContain(
      t(
        "Open or start a session to view and select its models. You can connect a provider before starting a session.",
      ),
    );
    const refresh = document.querySelector<HTMLButtonElement>(
      `[aria-label="${t("Refresh models")}"]`,
    )!;
    expect(refresh.disabled).toBe(true);
    act(() => refresh.click());
    expect(onRefresh).not.toHaveBeenCalled();
    const thinking = [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
      (el) => el.textContent === t("high"),
    );
    expect(thinking).toHaveLength(1);
    expect(thinking[0]!.disabled).toBe(true);
    act(() => thinking[0]!.click());
    expect(onChooseThinking).not.toHaveBeenCalled();
    const compact = document.querySelector<HTMLElement>(
      `[role="checkbox"][aria-label="${t("Auto-compact")}"]`,
    )!;
    act(() => compact.click());
    expect(onToggleAutoCompaction).not.toHaveBeenCalled();
    const connect = [...document.querySelectorAll("button")].find(
      (el) => el.textContent === t("Connect a provider"),
    )!;
    act(() => connect.click());
    expect(onConnect).toHaveBeenCalledOnce();
  });

  it.each([null, { appId: "live", models: [], thinkingLevels: [] } as unknown as ChatSession])(
    "shows terminal guidance without a Connect button when in-app login is unsupported",
    (session) => {
      const onConnect = vi.fn();
      act(() =>
        root.render(
          createElement(ModelPickerDialog, {
            open: true,
            session,
            loginSupported: false,
            onConnect,
            onRefresh: async () => {},
            onOpenChange: () => {},
            onChooseModel: async () => {},
            onChooseThinking: async () => {},
            onToggleAutoCompaction: async () => {},
          }),
        ),
      );
      expect(document.body.textContent).toContain(
        t(
          "In-app sign-in is not available on this version of Windows. Sign in from a terminal with brandy's profile.",
        ),
      );
      expect(
        [...document.querySelectorAll("button")].some(
          (el) => el.textContent === t("Connect a provider"),
        ),
      ).toBe(false);
      expect(onConnect).not.toHaveBeenCalled();
      const refresh = document.querySelector<HTMLButtonElement>(
        `[aria-label="${t("Refresh models")}"]`,
      )!;
      expect(refresh.disabled).toBe(!session?.appId);
      expect(document.body.textContent).toContain(
        session?.appId
          ? t(
              "Run these commands in PowerShell. Replace <provider> with the provider ID, then refresh the model list.",
            )
          : t(
              "Run these commands in PowerShell. Replace <provider> with the provider ID, then open or start a session.",
            ),
      );
      if (!session?.appId) expect(document.body.textContent).not.toContain("then refresh");
    },
  );
});
