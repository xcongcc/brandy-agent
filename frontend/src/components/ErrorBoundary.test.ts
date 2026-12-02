import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import { toast } from "../lib/toast";
import { clearUiErrors, uiErrors } from "../lib/ui-errors";
import {
  DialogBoundary,
  ErrorBoundary,
  PanelErrorFallback,
  rootErrorOptions,
} from "./ErrorBoundary";

const mocks = vi.hoisted(() => ({ diagnostics: vi.fn() }));
vi.mock("../lib/api", () => ({ api: { diagnostics: mocks.diagnostics } }));
vi.mock("../lib/toast", () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

let roots: Root[] = [];
let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // Without it React warns through console.error, which the tests count.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  clearUiErrors();
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.diagnostics.mockReset();
  vi.mocked(toast.success).mockClear();
});

afterEach(async () => {
  for (const root of roots) await act(async () => root.unmount());
  roots = [];
  document.body.innerHTML = "";
  consoleError.mockRestore();
  vi.unstubAllGlobals();
  setLocale("en");
});

async function render(node: ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container, rootErrorOptions);
  roots.push(root);
  await act(async () => root.render(node));
  return {
    container,
    rerender: (next: ReactNode) => act(async () => root.render(next)),
  };
}

const control = { fail: true };
function Fragile({ label = "child ok" }: { label?: string }) {
  if (control.fail) throw new Error('could not read "secret payload"');
  return createElement("span", null, label);
}

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === name,
  );
  if (!found) throw new Error(`missing button ${name}`);
  return found;
}

function tree(resetKey = "a", kind: "retry" | "restart" = "retry") {
  return createElement(
    "div",
    null,
    createElement("p", null, "sibling"),
    createElement(ErrorBoundary, {
      region: "test-region",
      resetKeys: [resetKey],
      fallback: ({ reset, repeated }) =>
        createElement(PanelErrorFallback, { kind, reset, repeated }),
      children: createElement(Fragile),
    }),
  );
}

describe("ErrorBoundary", () => {
  it("shows the fallback, keeps siblings, and logs and records the error once", async () => {
    control.fail = true;
    const view = await render(tree());
    const text = view.container.textContent ?? "";
    expect(text).toContain("sibling");
    expect(text).toContain("This part of the window hit an error.");
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError.mock.calls[0]?.[0]).toBe("[ui-error:test-region]");
    const records = uiErrors();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ region: "test-region", name: "Error", count: 1 });
    expect(records[0]?.message).toBe("could not read …");
    expect(records[0]?.components).toContain("Fragile");
  });

  it("renders the fixed child after Try again", async () => {
    control.fail = true;
    const view = await render(tree());
    control.fail = false;
    await act(async () => button("Try again").click());
    expect(view.container.textContent).toContain("child ok");
  });

  it("switches to restart copy when Try again fails again, and resets on new data", async () => {
    control.fail = true;
    const view = await render(tree("a"));
    await act(async () => button("Try again").click());
    expect(view.container.textContent).toContain("brandy hit an interface error");
    expect(view.container.textContent).toContain("Reload window");
    expect(consoleError).toHaveBeenCalledTimes(2);

    control.fail = false;
    await view.rerender(tree("b"));
    expect(view.container.textContent).toContain("child ok");
  });

  it("treats new data that fails in the same commit as a first failure", async () => {
    control.fail = false;
    const view = await render(tree("a"));
    expect(view.container.textContent).toContain("child ok");

    control.fail = true;
    await view.rerender(tree("b"));
    const text = view.container.textContent ?? "";
    expect(text).toContain("This part of the window hit an error.");
    expect(text).not.toContain("brandy hit an interface error");
    expect(consoleError).toHaveBeenCalledTimes(1);

    // A later failure for other data, after Try again succeeded, is a first failure too.
    control.fail = false;
    await act(async () => button("Try again").click());
    control.fail = true;
    await view.rerender(tree("c"));
    expect(view.container.textContent).toContain("This part of the window hit an error.");
    expect(view.container.textContent).not.toContain("brandy hit an interface error");
    expect(consoleError).toHaveBeenCalledTimes(2);
  });

  it("copies a report with the redacted error and no payload", async () => {
    control.fail = true;
    mocks.diagnostics.mockResolvedValueOnce(null);
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      await render(tree());
      await act(async () => button("Copy details").click());
      const report = String(writeText.mock.calls[0]?.[0]);
      expect(report).toContain("Recent interface errors");
      expect(report).toContain("test-region Error: could not read …");
      expect(report).not.toContain("secret payload");
      expect(toast.success).toHaveBeenCalledWith("Details copied");
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("translates the fallback", async () => {
    setLocale("zh");
    control.fail = true;
    const view = await render(tree("a", "restart"));
    const text = view.container.textContent ?? "";
    expect(text).toContain("brandy 界面出错了");
    expect(text).toContain("重试");
    expect(text).toContain("重新载入窗口");
    expect(text).toContain("复制详情");
  });
});

describe("DialogBoundary", () => {
  function dialog(open: boolean, onOpenChange = vi.fn()) {
    return createElement(DialogBoundary, {
      region: "pi-config",
      open,
      onOpenChange,
      kind: "config",
      children: open ? createElement(Fragile, { label: "dialog ok" }) : null,
    });
  }

  it("shows the config copy, copies the settings path, and retries on reopen", async () => {
    control.fail = true;
    mocks.diagnostics.mockResolvedValueOnce({
      appVersion: "0.0.0",
      platform: "linux",
      arch: "x64",
      dataDir: "/data/brandy",
      settings: "/data/brandy/settings.json",
      pi: { found: true, compatible: true, checking: false },
      notes: [],
    });
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      const onOpenChange = vi.fn();
      const view = await render(dialog(true, onOpenChange));
      const text = document.body.textContent ?? "";
      expect(text).toContain("A settings file may contain a value brandy cannot show.");
      expect(uiErrors()[0]?.region).toBe("dialog:pi-config");

      await act(async () => button("Copy details").click());
      expect(String(writeText.mock.calls[0]?.[0])).toContain(
        "settings: /data/brandy/settings.json",
      );

      // Escape closes the fallback like the real dialog.
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything());

      control.fail = false;
      await view.rerender(dialog(false));
      await view.rerender(dialog(true));
      expect(document.body.textContent).toContain("dialog ok");
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });
});
