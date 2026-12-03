import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ExtensionDialog } from "../lib/pi-types";
import { clearUiErrors, uiErrors } from "../lib/ui-errors";
import { DialogDockBoundary } from "./DialogDock";
import { rootErrorOptions } from "./ErrorBoundary";

vi.mock("../lib/approval", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/approval")>()),
  parseApprovalRequest: () => {
    throw new Error("bad approval request");
  },
}));

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  clearUiErrors();
});

afterEach(() => {
  document.body.innerHTML = "";
  consoleError.mockRestore();
  vi.unstubAllGlobals();
});

describe("DialogDockBoundary", () => {
  it("keeps a way to answer pi when the dock cannot render", async () => {
    const onRespond = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container, rootErrorOptions);
    const dialog = {
      type: "extension_ui_request",
      id: "d1",
      method: "select",
      title: "brandy-agent:approval\n{}",
      options: ["Allow once", "Deny"],
    } as ExtensionDialog;
    await act(async () =>
      root.render(createElement(DialogDockBoundary, { dialog, pending: 1, onRespond })),
    );

    expect(container.textContent).toContain("Could not display this request");
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(uiErrors()[0]?.region).toBe("dialog-dock");
    const cancel = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Cancel request",
    );
    await act(async () => cancel!.click());
    expect(onRespond).toHaveBeenCalledExactlyOnceWith({ cancelled: true });
    await act(async () => root.unmount());
  });

  it("returns focus to the composer when the fallback's Cancel request answers", async () => {
    const stage = document.createElement("div");
    stage.dataset.composerStage = "";
    const composer = document.createElement("textarea");
    stage.append(composer);
    const container = document.createElement("div");
    document.body.append(container, stage);
    const root = createRoot(container, rootErrorOptions);
    const dialog = {
      type: "extension_ui_request",
      id: "d3",
      method: "select",
      title: "brandy-agent:approval\n{}",
      options: ["Allow once", "Deny"],
    } as ExtensionDialog;
    await act(async () =>
      root.render(createElement(DialogDockBoundary, { dialog, pending: 1, onRespond: vi.fn() })),
    );
    const cancel = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Cancel request",
    )!;
    cancel.focus();
    await act(async () => cancel.click());
    // pi accepted the answer, so the request leaves.
    await act(async () => root.render(null));
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement).toBe(composer);
    await act(async () => root.unmount());
  });

  it("still times out the request while the fallback is shown", async () => {
    vi.useFakeTimers();
    try {
      const onTimeout = vi.fn();
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container, rootErrorOptions);
      const dialog = {
        type: "extension_ui_request",
        id: "d2",
        method: "select",
        title: "brandy-agent:approval\n{}",
        options: ["Allow once", "Deny"],
        timeout: 5000,
      } as ExtensionDialog;
      await act(async () =>
        root.render(
          createElement(DialogDockBoundary, { dialog, pending: 1, onRespond: vi.fn(), onTimeout }),
        ),
      );
      expect(container.textContent).toContain("Could not display this request");
      await act(async () => vi.advanceTimersByTime(4999));
      expect(onTimeout).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTime(1));
      expect(onTimeout).toHaveBeenCalledOnce();
      await act(async () => root.unmount());
    } finally {
      vi.useRealTimers();
    }
  });
});
