import userEvent from "@testing-library/user-event";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import type { Model } from "../lib/pi-types";
import { useChat, type ChatSession } from "../store/chat";
import {
  dropPlanReview,
  openPlanReview,
  PlanReviewDialog,
  PlanReviewDialogs,
  type PlanReviewTarget,
  setPlanReviewOpen,
} from "./PlanReviewDialog";

const toast = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("../lib/toast", () => ({ toast }));

let host: HTMLDivElement;
let root: Root;
let opener: HTMLButtonElement;
let composer: HTMLTextAreaElement;

const model = (id: string, name: string): Model => ({
  provider: "p",
  id,
  name,
  api: "test",
  contextWindow: 1000,
  maxTokens: 100,
  reasoning: false,
  input: ["text"],
});
const current = model("plan-model", "Plan model");
const impl = model("impl-model", "Implementation model");
const PLAN = "1. Change a.ts\n2. Test it";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  toast.error.mockClear();
  // The plan card's Edit plan button and the composer.
  opener = document.createElement("button");
  opener.dataset.planEdit = "";
  const stage = document.createElement("div");
  stage.dataset.composerStage = "";
  composer = document.createElement("textarea");
  stage.append(composer);
  host = document.createElement("div");
  document.body.append(opener, stage, host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  setLocale("en");
  vi.unstubAllGlobals();
});

const frames = async (count: number) => {
  for (let i = 0; i < count; i++)
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
};

type Props = Parameters<typeof PlanReviewDialog>[0];

function show(props: Partial<Props> = {}) {
  const onApprove = vi.fn<Props["onApprove"]>(async () => {});
  let open = true;
  const onOpenChange = vi.fn((next: boolean) => {
    open = next;
    render();
  });
  let extra = props;
  const render = () =>
    act(() =>
      root.render(
        createElement(PlanReviewDialog, {
          open,
          onOpenChange,
          plan: PLAN,
          models: [current, impl],
          model: current,
          ready: true,
          onApprove,
          ...extra,
        }),
      ),
    );
  opener.focus();
  render();
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const fields = () => [
    ...document.querySelectorAll<HTMLTextAreaElement>('[role="dialog"] textarea'),
  ];
  const button = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent === name,
    );
  const update = (next: Partial<Props>) => {
    extra = { ...extra, ...next };
    render();
  };
  return { onApprove, onOpenChange, dialog, fields, button, update };
}

it("opens on the plan, focused, with the current model chosen", async () => {
  const { dialog, fields } = show();
  await frames(2);
  const [plan, notes] = fields();
  expect(document.activeElement).toBe(plan);
  expect(plan!.value).toBe(PLAN);
  expect(notes!.value).toBe("");
  const title = document.getElementById(dialog()!.getAttribute("aria-labelledby")!);
  expect(title?.textContent).toBe("Review the plan");
  const combo = dialog()!.querySelector<HTMLInputElement>('input[role="combobox"]');
  expect(combo?.getAttribute("aria-label")).toBe("Model for the implementation");
  expect(combo?.value).toBe("Plan model");
});

it("approves without changes like the plain button", async () => {
  const { onApprove, onOpenChange, button } = show();
  await frames(2);
  await act(async () => button("Approve and start")!.click());
  expect(onApprove).toHaveBeenCalledExactlyOnceWith({});
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
});

it("sends the edited plan and the notes", async () => {
  const { onApprove, fields, button } = show();
  await frames(2);
  const [plan, notes] = fields();
  await act(() => userEvent.type(plan!, "{Enter}3. Ship it"));
  await act(() => userEvent.type(notes!, "Keep the API{Enter}中文"));
  await act(async () => button("Approve and start")!.click());
  expect(onApprove).toHaveBeenCalledExactlyOnceWith({
    plan: `${PLAN}\n3. Ship it`,
    notes: "Keep the API\n中文",
  });
});

it("sends a model other than the current one", async () => {
  const { onApprove, dialog, button } = show();
  await frames(2);
  const combo = dialog()!.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  await act(() => userEvent.click(combo));
  await frames(2);
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
    el.textContent?.includes("Implementation model"),
  );
  await act(() => userEvent.click(option!));
  await act(async () => button("Approve and start")!.click());
  expect(onApprove).toHaveBeenCalledExactlyOnceWith({
    model: { provider: "p", id: "impl-model" },
  });
});

it("approves once, and keeps the dialog while the approval is pending", async () => {
  let resolve!: () => void;
  const onApprove = vi.fn(() => new Promise<void>((done) => (resolve = done)));
  const { button, dialog, onOpenChange } = show({ onApprove });
  await frames(2);
  const approve = button("Approve and start")!;
  await act(async () => {
    approve.click();
    approve.click();
  });
  expect(onApprove).toHaveBeenCalledOnce();
  expect(button("Starting…")?.disabled).toBe(true);
  expect(button("Cancel")?.disabled).toBe(true);
  await act(() => userEvent.keyboard("{Escape}"));
  expect(dialog()).not.toBeNull();
  expect(onOpenChange).not.toHaveBeenCalled();
  await act(async () => resolve());
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
});

it("keeps the dialog and the edits when the approval fails", async () => {
  const onApprove = vi.fn(() => Promise.reject(new Error("Model not found: p/impl-model")));
  const { fields, button, dialog } = show({ onApprove });
  await frames(2);
  await act(() => userEvent.type(fields()[1]!, "note"));
  await act(async () => button("Approve and start")!.click());
  expect(toast.error).toHaveBeenCalledWith("Model not found: p/impl-model");
  expect(dialog()).not.toBeNull();
  expect(fields()[1]!.value).toBe("note");
  expect(button("Approve and start")?.disabled).toBe(false);
});

it("says why it cannot approve", async () => {
  const { fields, button, update } = show();
  await frames(2);
  const approve = () => button("Approve and start")!;
  const hint = () => document.getElementById(approve().getAttribute("aria-describedby")!);
  await act(() => userEvent.clear(fields()[0]!));
  expect(approve().disabled).toBe(true);
  expect(fields()[0]!.getAttribute("aria-invalid")).toBe("true");
  expect(hint()?.textContent).toBe("Enter a plan to approve it.");
  update({ ready: false });
  expect(hint()?.textContent).toBe(
    "The plan is not waiting for approval now. Your edits are kept.",
  );
});

it("closes on Esc without approving and returns focus to Edit plan", async () => {
  const { onApprove, onOpenChange, dialog } = show();
  await frames(2);
  await act(() => userEvent.keyboard("{Escape}"));
  await frames(2);
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
  expect(dialog()).toBeNull();
  expect(onApprove).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(opener);
});

it("returns focus to the composer when the plan card left", async () => {
  const { button } = show();
  await frames(2);
  opener.remove();
  await act(async () => button("Approve and start")!.click());
  await frames(2);
  expect(document.activeElement).toBe(composer);
});

it("has a Chinese interface", async () => {
  setLocale("zh");
  const { dialog, button } = show();
  await frames(2);
  const title = document.getElementById(dialog()!.getAttribute("aria-labelledby")!);
  expect(title?.textContent).toBe("审阅计划");
  expect(button("批准并开始")).toBeDefined();
});

describe("drafts per chat and plan", () => {
  const a = { key: "A", entryId: "a1", plan: "Plan A" };
  const b = { key: "B", entryId: "b1", plan: "Plan B" };

  it("keeps the other chat's draft when a review opens", () => {
    let drafts = openPlanReview([], a);
    expect(drafts).toEqual([{ ...a, open: true }]);
    drafts = openPlanReview(drafts, b);
    expect(drafts).toEqual([
      { ...a, open: false },
      { ...b, open: true },
    ]);
    // Opening A again reuses its draft; the text it started from stays.
    drafts = openPlanReview(drafts, { ...a, plan: "newer text" });
    expect(drafts).toEqual([
      { ...a, open: true },
      { ...b, open: false },
    ]);
    expect(setPlanReviewOpen(drafts, a, false)[0]?.open).toBe(false);
    // A new plan in chat A is another draft; the old one goes when it is no longer offered.
    drafts = openPlanReview(drafts, { ...a, entryId: "a2" });
    expect(drafts.map((d) => `${d.key}:${d.entryId}:${d.open}`)).toEqual([
      "A:a1:false",
      "B:b1:false",
      "A:a2:true",
    ]);
    expect(dropPlanReview(drafts, a).map((d) => `${d.key}:${d.entryId}`)).toEqual(["B:b1", "A:a2"]);
  });

  const session = (key: string, offered: string | undefined) =>
    ({
      key,
      appId: key,
      status: "ready",
      statuses: { "brandy-agent:plan": "plan", "brandy-agent:plan-candidate": offered },
      streaming: false,
      compacting: false,
      dialogs: [],
      queues: { steering: [], followUp: [] },
      models: [current, impl],
      model: current,
    }) as unknown as ChatSession;

  it("keeps chat A's edits across chat B's review and drops only a plan no longer offered", async () => {
    useChat.setState({ sessions: { A: session("A", "a1"), B: session("B", "b1") } });
    const onGone = vi.fn();
    let drafts: PlanReviewTarget[] = [];
    const render = () =>
      act(() =>
        root.render(
          createElement(PlanReviewDialogs, {
            drafts,
            onOpenChange: (target: PlanReviewTarget, open: boolean) => {
              drafts = setPlanReviewOpen(drafts, target, open);
              render();
            },
            onGone,
          }),
        ),
      );
    const notes = () =>
      document.querySelectorAll<HTMLTextAreaElement>('[role="dialog"] textarea')[1]!;
    drafts = openPlanReview(drafts, a);
    render();
    await frames(2);
    await act(() => userEvent.type(notes(), "note for A"));
    await act(() => userEvent.keyboard("{Escape}"));
    drafts = openPlanReview(drafts, b);
    render();
    await frames(2);
    expect(notes().value).toBe("");
    drafts = openPlanReview(drafts, a);
    render();
    await frames(2);
    expect(notes().value).toBe("note for A");
    expect(onGone).not.toHaveBeenCalled();
    // Chat A's run starts: only its draft is gone.
    act(() =>
      useChat.setState((state) => ({
        sessions: { ...state.sessions, A: session("A", undefined) },
      })),
    );
    expect(onGone.mock.calls.map(([t]) => t.key)).toEqual(["A"]);
  });
});
