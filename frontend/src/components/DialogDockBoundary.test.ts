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
});
