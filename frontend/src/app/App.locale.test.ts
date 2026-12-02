import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getLocale, setLocale } from "../lib/i18n";
import { mockBootstrap } from "../lib/mock";
import type { Bootstrap } from "../lib/types";
import { renderRoot } from "./root";

// The page inside the shell, which shows Chinese (`App.Locale` = zh-Hans).
vi.mock("mygo-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("mygo-runtime")>()),
  isMyGo: () => true,
  locale: () => "zh-Hans",
}));

const boot = vi.hoisted(() => ({ resolve: null as ((value: unknown) => void) | null }));
vi.mock("../lib/api", () => ({
  insideShell: false,
  api: new Proxy(
    {},
    {
      get: (_, name: string) => {
        if (name === "bootstrap") return () => new Promise((resolve) => (boot.resolve = resolve));
        if (name === "listSessions") return async () => [];
        return name.startsWith("on") ? () => () => {} : async () => undefined;
      },
    },
  ),
}));
vi.mock("../lib/toast", () => ({
  Toaster: () => null,
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    promise: vi.fn(),
  }),
}));

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let root: Root | null = null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  setLocale("en");
});

/** Every text the container showed, including text React replaced since. */
function recordTexts(container: HTMLElement): { texts: string[]; stop: () => void } {
  const texts: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.oldValue) texts.push(record.oldValue);
      for (const node of record.addedNodes) texts.push(node.textContent ?? "");
    }
  });
  observer.observe(container, {
    childList: true,
    subtree: true,
    characterData: true,
    characterDataOldValue: true,
  });
  return {
    texts,
    stop: () => {
      for (const record of observer.takeRecords()) {
        if (record.oldValue) texts.push(record.oldValue);
        for (const node of record.addedNodes) texts.push(node.textContent ?? "");
      }
      observer.disconnect();
    },
  };
}

describe("the first paint", () => {
  it("is in the shell's language from the splash on, with no English frame", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const seen = recordTexts(container);
    await act(async () => {
      root = renderRoot(container);
    });
    expect(getLocale()).toBe("zh");
    expect(container.textContent).toContain("正在启动 brandy…");

    const next: Bootstrap = { ...mockBootstrap(), language: "zh", systemLanguage: "zh" };
    await act(async () => {
      boot.resolve?.(next);
    });
    seen.stop();
    expect(container.textContent).toContain("新对话");
    const english = seen.texts.filter((text) => /Starting brandy|New chat/.test(text));
    expect(english).toEqual([]);
  });
});
