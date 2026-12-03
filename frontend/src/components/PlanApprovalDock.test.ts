import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import { PlanAnnouncer, PlanApprovalDock } from "./PlanApprovalDock";

const toast = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("../lib/toast", () => ({ toast }));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  toast.error.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setLocale("en");
  vi.unstubAllGlobals();
});

type Props = Parameters<typeof PlanApprovalDock>[0];

function render(props: Partial<Props> = {}) {
  const full: Props = {
    onApprove: async () => {},
    onKeepPlanning: () => {},
    onExit: () => {},
    ...props,
  };
  act(() => root.render(createElement(PlanApprovalDock, full)));
}

const buttons = () => [...host.querySelectorAll("button")];

function button(name: string): HTMLButtonElement {
  const match = buttons().find((b) => b.textContent === name);
  if (!match) throw new Error(`no button ${name}`);
  return match;
}

it("names the region and lists the actions in order, without taking focus", () => {
  const focused = document.activeElement;
  render();
  const region = host.querySelector("section");
  const title = document.getElementById(region!.getAttribute("aria-labelledby")!);
  expect(title?.textContent).toBe("Plan ready");
  expect(buttons().map((b) => b.textContent)).toEqual([
    "Approve and start",
    "Keep planning",
    "Exit plan mode",
  ]);
  // The announcement lives in PlanAnnouncer, which outlives the card.
  expect(host.querySelector('[role="status"]')).toBeNull();
  expect(document.activeElement).toBe(focused);
});

it("shows the labels in Chinese", () => {
  setLocale("zh");
  render();
  expect(host.querySelector("h2")?.textContent).toBe("计划已就绪");
  expect(buttons().map((b) => b.textContent)).toEqual(["批准并开始", "继续规划", "退出计划模式"]);
});

it("approves once and disables every action while the request is pending", async () => {
  let resolve!: () => void;
  const onApprove = vi.fn(() => new Promise<void>((done) => (resolve = done)));
  render({ onApprove });
  act(() => button("Approve and start").click());
  act(() => button("Starting…").click());
  expect(onApprove).toHaveBeenCalledOnce();
  expect(buttons().every((b) => b.disabled)).toBe(true);
  await act(async () => resolve());
  expect(buttons().some((b) => b.disabled)).toBe(false);
  expect(toast.error).not.toHaveBeenCalled();
});

it("reports a failed request and enables the actions again", async () => {
  render({ onApprove: () => Promise.reject(new Error("pi is not running")) });
  await act(async () => button("Approve and start").click());
  expect(toast.error).toHaveBeenCalledWith("pi is not running");
  expect(button("Approve and start").disabled).toBe(false);
});

it("moves to the composer or exits plan mode", () => {
  const onKeepPlanning = vi.fn();
  const onExit = vi.fn();
  render({ onKeepPlanning, onExit });
  act(() => button("Keep planning").click());
  expect(onKeepPlanning).toHaveBeenCalledOnce();
  act(() => button("Exit plan mode").click());
  expect(onExit).toHaveBeenCalledOnce();
});

it("keeps an empty status region and fills it when a plan is offered", () => {
  const announce = (candidate: string | null) =>
    act(() => root.render(createElement(PlanAnnouncer, { candidate })));
  announce(null);
  const region = host.querySelector('[role="status"]');
  expect(region?.textContent).toBe("");
  announce("a1");
  // The same element, so a screen reader already watching it reads the change.
  expect(host.querySelector('[role="status"]')).toBe(region);
  expect(region?.textContent).toBe("Plan ready");
  announce(null);
  expect(region?.textContent).toBe("");
  setLocale("zh");
  announce("a2");
  expect(region?.textContent).toBe("计划已就绪");
});
