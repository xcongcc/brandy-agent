import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { RenameDialog } from "./RenameDialog";

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

it("opens an unnamed session with an empty value and its title as the placeholder", () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        createElement(RenameDialog, {
          open: true,
          onOpenChange: () => {},
          initial: "",
          placeholder: "Fix the build",
          onSave: async () => {},
        }),
      ),
    );
    const input = document.body.querySelector<HTMLInputElement>("input");
    expect(input?.value).toBe("");
    expect(input?.placeholder).toBe("Fix the build");
    const save = [...document.body.querySelectorAll("button")].find(
      (b) => b.textContent === "Save",
    );
    expect(save?.disabled).toBe(true);
  } finally {
    act(() => root.unmount());
  }
});
