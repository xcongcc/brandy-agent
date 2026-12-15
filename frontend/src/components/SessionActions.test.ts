import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { t } from "../lib/i18n";
import { pressWithMouse } from "../lib/test-press";
import { SessionActions } from "./SessionActions";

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

describe("SessionActions", () => {
  it("uses the shared tooltip and still opens the menu", async () => {
    const onRename = vi.fn();
    const noop = () => {};
    act(() =>
      root.render(
        createElement(SessionActions, {
          onRename,
          onClone: noop,
          onTree: noop,
          onCompact: noop,
          onCompactFocus: noop,
          onSlim: noop,
          onExport: noop,
          onReveal: noop,
          onClose: noop,
          onDelete: noop,
        }),
      ),
    );
    const trigger = host.querySelector<HTMLButtonElement>(
      `[aria-label="${t("Session actions")}"]`,
    )!;
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger.hasAttribute("title")).toBe(false);

    await pressWithMouse(trigger);
    const rename = [...document.querySelectorAll('[data-slot="menu-item"]')].find((item) =>
      item.textContent?.includes(t("Rename session…")),
    ) as HTMLElement | undefined;
    expect(rename).toBeDefined();
    await act(async () => rename!.click());
    expect(onRename).toHaveBeenCalledTimes(1);
  });
});
