import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import { ExtensionStatusRail } from "./ExtensionStatusRail";

const LONG = "indexing 40% of /Users/me/projects/a-very-long-repository-name/src/components/deep";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setLocale("en");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function render(props: Parameters<typeof ExtensionStatusRail>[0]) {
  act(() => root.render(createElement(ExtensionStatusRail, props)));
}

it("leaves the permission mode to the composer chip", () => {
  render({
    statuses: { "brandy-agent:guard": "allow", "other-extension": "indexing" },
    widgets: {},
  });
  expect(host.querySelector("[data-extension-status]")?.textContent).toBe(
    "other-extension: indexing",
  );
  render({ statuses: { "brandy-agent:guard": "smart" }, widgets: {} });
  expect(host.textContent).toBe("");
});

it("leaves plan mode to the Plan button and the plan reply to the plan card", () => {
  render({
    statuses: { "brandy-agent:plan": "plan", "brandy-agent:plan-candidate": "a1b2c3" },
    widgets: {},
  });
  expect(host.textContent).toBe("");
});

it("exposes each status by its source and full value without a native title", () => {
  render({ statuses: { "pi-lens": LONG }, widgets: {} });
  expect(host.querySelectorAll("[title]")).toHaveLength(0);
  const list = host.querySelector('ul[role="list"]');
  expect(list?.getAttribute("aria-label")).toBe("Extension status");
  const entries = list!.querySelectorAll("li");
  expect(entries).toHaveLength(1);
  const trigger = entries[0]!.querySelector("button");
  expect(trigger?.textContent).toBe(`pi-lens: ${LONG}`);
});

it("renders the list only when there are statuses", () => {
  render({ statuses: {}, widgets: { todo: ["a"] }, showWidgets: true });
  expect(host.querySelector("button")).not.toBeNull();
  expect(host.querySelector("ul")).toBeNull();
});

it("makes status pills Tab stops in order before the widgets toggle", () => {
  render({
    statuses: { "pi-lens": "indexing", "pi-git": "clean" },
    widgets: { todo: ["a"] },
    showWidgets: true,
  });
  const buttons = [...host.querySelectorAll("button")];
  expect(buttons.map((b) => b.dataset.extensionStatus ?? b.textContent)).toEqual([
    "pi-lens",
    "pi-git",
    "1 widget",
  ]);
  for (const button of buttons) {
    expect(button.tabIndex).toBeGreaterThanOrEqual(0);
    button.focus();
    expect(document.activeElement).toBe(button);
  }
});

it("shows the source and full value in the shared tooltip", () => {
  vi.useFakeTimers();
  render({ statuses: { "pi-lens": LONG }, widgets: {} });
  const trigger = host.querySelector<HTMLElement>("[data-extension-status]")!;
  act(() => {
    trigger.dispatchEvent(new PointerEvent("pointerenter", { bubbles: true }));
    trigger.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    trigger.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  });
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  const popup = [...document.body.children].find(
    (el) => el !== host && el.textContent?.includes(LONG),
  );
  expect(popup?.textContent).toBe(`pi-lens${LONG}`);
});

it("reports the widgets panel state on its toggle", () => {
  render({ statuses: {}, widgets: { todo: ["a"] }, showWidgets: true });
  const toggle = host.querySelector("button")!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.hasAttribute("aria-controls")).toBe(false);
  act(() => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const panel = document.getElementById(toggle.getAttribute("aria-controls")!);
  expect(panel?.textContent).toContain("todo");
  act(() => toggle.click());
  expect(toggle.hasAttribute("aria-controls")).toBe(false);
});

it("labels the list in Chinese", () => {
  setLocale("zh");
  render({ statuses: { "pi-lens": "indexing" }, widgets: {} });
  expect(host.querySelector("ul")?.getAttribute("aria-label")).toBe("扩展状态");
});
