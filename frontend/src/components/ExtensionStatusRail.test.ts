import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { ExtensionStatusRail } from "./ExtensionStatusRail";

it("leaves the permission mode to the composer chip", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        createElement(ExtensionStatusRail, {
          statuses: { "brandy-agent:guard": "allow", "other-extension": "indexing" },
          widgets: {},
        }),
      ),
    );
    expect(host.textContent).toBe("indexing");
    act(() =>
      root.render(
        createElement(ExtensionStatusRail, {
          statuses: { "brandy-agent:guard": "smart" },
          widgets: {},
        }),
      ),
    );
    expect(host.textContent).toBe("");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
