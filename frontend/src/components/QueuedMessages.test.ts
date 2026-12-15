import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import { QueuedMessages } from "./QueuedMessages";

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

type Props = Parameters<typeof QueuedMessages>[0];

function render(props: Partial<Props>) {
  const full: Props = {
    queues: { steering: [], followUp: [] },
    onEdit: () => {},
    onStopRetry: () => {},
    ...props,
  };
  act(() => root.render(createElement(QueuedMessages, full)));
}

function button(name: string): HTMLButtonElement {
  const match = [...host.querySelectorAll("button")].find((b) => b.textContent === name);
  if (!match) throw new Error(`no button ${name}`);
  return match;
}

it("renders nothing without a queue or a retry", () => {
  render({});
  expect(host.textContent).toBe("");
});

it("lists steering and follow-up messages in order with their labels", () => {
  render({ queues: { steering: ["first", "second"], followUp: ["later"] } });
  const list = host.querySelector('ul[role="list"]');
  expect(list?.getAttribute("aria-label")).toBe("Queued messages");
  const rows = [...list!.querySelectorAll("li")].map((li) => li.textContent);
  expect(rows).toEqual(["Queuedfirst", "Queuedsecond", "After this runlater"]);
  // The full text is reachable by Tab through the tooltip trigger, not a native title.
  expect(host.querySelectorAll("[title]")).toHaveLength(0);
  expect(host.querySelectorAll("button[data-queued-message]")).toHaveLength(3);
});

it("moves the queue to the composer from one button", () => {
  const onEdit = vi.fn();
  render({ queues: { steering: ["first"], followUp: [] }, onEdit });
  act(() => button("Edit queued messages").click());
  expect(onEdit).toHaveBeenCalledOnce();
});

it("shows the retry attempt, a countdown, the error, and Stop retrying", () => {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  const onStopRetry = vi.fn();
  render({
    retry: { attempt: 2, maxAttempts: 3, message: "529 overloaded", retryAt: 14_000 },
    onStopRetry,
  });
  expect(host.querySelector('[role="status"]')?.textContent).toBe("Retrying 2 of 3");
  const countdown = () => host.querySelector("[data-retry-countdown]")?.textContent;
  expect(countdown()).toBe("Next try in 4s");
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(countdown()).toBe("Next try in 3s");
  expect(host.textContent).toContain("529 overloaded");
  act(() => button("Stop retrying").click());
  expect(onStopRetry).toHaveBeenCalledOnce();
  act(() => {
    vi.advanceTimersByTime(3000);
  });
  expect(countdown()).toBe("Trying again…");
  // pi cannot cancel an attempt that is already running.
  expect(host.textContent).not.toContain("Stop retrying");
});

it("disables Stop retrying while the cancel is pending", () => {
  render({
    retry: { attempt: 1, maxAttempts: 3, retryAt: Date.now() + 5000 },
    cancelling: true,
  });
  expect(button("Stop retrying").disabled).toBe(true);
});

it("shows Chinese labels", () => {
  setLocale("zh");
  vi.useFakeTimers();
  vi.setSystemTime(0);
  render({
    queues: { steering: ["a"], followUp: ["b"] },
    retry: { attempt: 1, maxAttempts: 3, retryAt: 2000 },
  });
  expect(host.textContent).toContain("排队中");
  expect(host.textContent).toContain("本轮结束后");
  expect(host.textContent).toContain("编辑排队消息");
  expect(host.textContent).toContain("第 1/3 次重试");
  expect(host.textContent).toContain("2 秒后重试");
  expect(host.textContent).toContain("停止重试");
});

it("shows a compaction in progress with pi's reason", () => {
  render({ compacting: true, compactionReason: "overflow" });
  expect(host.textContent).toContain("Compacting context");
  expect(host.querySelector("[data-compaction-reason]")?.textContent).toBe(
    "The last request did not fit in the context window; pi is compacting and will try again",
  );
  render({ compacting: true, compactionReason: undefined });
  expect(host.querySelector("[data-compaction-reason]")?.textContent).toBe("");
  // SessionAnnouncer reads it; the row adds no live region.
  expect(host.querySelector('[role="status"]')).toBeNull();
  render({ compacting: false });
  expect(host.textContent).toBe("");
});
