import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import { PlanApprovalDock } from "./PlanApprovalDock";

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
  // The announcement lives in SessionAnnouncer, which outlives the card.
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

it("approves once on a double click before the card re-renders", async () => {
  const onApprove = vi.fn(async () => {});
  render({ onApprove });
  const approve = button("Approve and start");
  await act(async () => {
    approve.click();
    approve.click();
  });
  expect(onApprove).toHaveBeenCalledOnce();
});

it("offers plan review after Approve and start when the plan's text is loaded", () => {
  const onReview = vi.fn();
  render({ onReview });
  expect(buttons().map((b) => b.textContent)).toEqual([
    "Approve and start",
    "Edit plan…",
    "Keep planning",
    "Exit plan mode",
  ]);
  act(() => button("Edit plan…").click());
  expect(onReview).toHaveBeenCalledOnce();
  setLocale("zh");
  render({ onReview });
  expect(buttons().map((b) => b.textContent)).toContain("编辑计划…");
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

describe("focus when the card leaves", () => {
  let composer: HTMLTextAreaElement;

  beforeEach(() => {
    const stage = document.createElement("div");
    stage.dataset.composerStage = "";
    composer = document.createElement("textarea");
    stage.append(composer);
    document.body.append(stage);
  });

  afterEach(() => {
    composer.parentElement?.remove();
  });

  const nextFrame = () =>
    act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

  it("moves focus to the composer after Approve and start succeeds", async () => {
    render({ onApprove: async () => {} });
    const approve = button("Approve and start");
    approve.focus();
    await act(async () => approve.click());
    // The run starts and the plan is no longer offered, so the card goes.
    act(() => root.render(null));
    await nextFrame();
    expect(document.activeElement).toBe(composer);
  });

  it("moves focus to the composer after Exit plan mode", async () => {
    render();
    const exit = button("Exit plan mode");
    exit.focus();
    act(() => exit.click());
    act(() => root.render(null));
    await nextFrame();
    expect(document.activeElement).toBe(composer);
  });

  it("keeps focus on the button when approving fails", async () => {
    render({ onApprove: () => Promise.reject(new Error("pi is not running")) });
    const approve = button("Approve and start");
    approve.focus();
    await act(async () => approve.click());
    await nextFrame();
    expect(document.activeElement).toBe(button("Approve and start"));
  });

  it("leaves focus alone when the card goes while the user is elsewhere", async () => {
    render();
    const other = document.createElement("input");
    document.body.append(other);
    other.focus();
    act(() => root.render(null));
    await nextFrame();
    expect(document.activeElement).toBe(other);
    other.remove();
  });
});
