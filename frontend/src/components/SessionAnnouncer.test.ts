import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import type { ExtensionDialog } from "../lib/pi-types";
import { SessionAnnouncer } from "./SessionAnnouncer";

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
  vi.unstubAllGlobals();
});

type Props = Parameters<typeof SessionAnnouncer>[0];

const idle: Props = {
  sessionKey: "s1",
  request: undefined,
  plan: null,
  streaming: false,
  failed: false,
};

let current: Props = idle;

function render(props: Partial<Props>) {
  current = { ...current, ...props };
  act(() => root.render(createElement(SessionAnnouncer, current)));
}

const region = () => host.querySelector<HTMLElement>('[role="status"]')!;

const nextFrame = () =>
  act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

/** Collects every text the region shows, including the clear before each announcement. */
function record() {
  const texts: string[] = [];
  const observer = new MutationObserver(() => texts.push(region().textContent ?? ""));
  observer.observe(region(), { childList: true, characterData: true, subtree: true });
  return { texts, stop: () => observer.disconnect() };
}

const approval = (id: string): ExtensionDialog =>
  ({
    type: "extension_ui_request",
    id,
    method: "select",
    title: `brandy-agent:approval\n${JSON.stringify({ tool: "bash", command: "ls", risks: [], floor: [] })}`,
    options: ["Allow once", "Deny"],
  }) as ExtensionDialog;

const question = (id: string, title: string): ExtensionDialog =>
  ({ type: "extension_ui_request", id, method: "input", title }) as ExtensionDialog;

it("announces nothing when a chat opens, whatever state it is in", async () => {
  current = idle;
  render({ sessionKey: null });
  const log = record();
  render({ sessionKey: "s2", request: approval("d1"), plan: "p1", streaming: false });
  render({ sessionKey: "s3", request: undefined, plan: null, streaming: true });
  render({ sessionKey: "s4", streaming: false });
  await nextFrame();
  expect(region().textContent).toBe("");
  expect(log.texts).toEqual([]);
  log.stop();
});

it("announces a new request once, not on a re-render", async () => {
  current = idle;
  render({});
  render({ request: approval("d1") });
  await nextFrame();
  expect(region().textContent).toBe("Approval needed: Allow bash?");
  const log = record();
  render({ request: { ...approval("d1") } });
  await nextFrame();
  expect(log.texts).toEqual([]);
  render({ request: question("d2", "Branch name?\nUsed for the worktree.") });
  await nextFrame();
  expect(region().textContent).toBe("Input needed: Branch name?");
  log.stop();
});

it("announces a ready plan and the end of a run, on the transition only", async () => {
  current = idle;
  render({ streaming: true });
  const log = record();
  // Streaming deltas re-render without a transition.
  render({ streaming: true });
  render({ streaming: true });
  await nextFrame();
  expect(log.texts).toEqual([]);
  render({ streaming: false, plan: "p1" });
  await nextFrame();
  expect(region().textContent).toBe("Response finished Plan ready");
  render({ streaming: true, plan: null });
  render({ streaming: false, failed: true });
  await nextFrame();
  expect(region().textContent).toBe("Run failed");
  log.stop();
});

it("announces the start of a compaction with pi's reason, once", async () => {
  current = idle;
  render({});
  render({ compacting: true, compactionReason: "threshold" });
  await nextFrame();
  expect(region().textContent).toBe(
    "The context reached the compaction threshold; pi is compacting it",
  );
  const log = record();
  render({ compacting: true, compactionReason: "threshold" });
  render({ compacting: false, compactionReason: undefined });
  await nextFrame();
  expect(log.texts).toEqual([]);
  render({ compacting: true, compactionReason: undefined });
  await nextFrame();
  expect(region().textContent).toBe("Compacting context");
  log.stop();
});

it("ignores a run that ends across a session switch", async () => {
  current = idle;
  render({ sessionKey: "s1", streaming: true });
  render({ sessionKey: "s2", streaming: false });
  await nextFrame();
  expect(region().textContent).toBe("");
});

it("clears before each announcement, so a repeated message is read again", async () => {
  current = idle;
  render({ streaming: true });
  render({ streaming: false });
  await nextFrame();
  const element = region();
  const log = record();
  render({ streaming: true });
  render({ streaming: false });
  await nextFrame();
  // The same element: a screen reader already watching it reads the change.
  expect(region()).toBe(element);
  expect(log.texts).toEqual(["", "Response finished"]);
  log.stop();
});

it("keeps every message that arrives in the same frame", async () => {
  current = idle;
  render({ streaming: true });
  render({ streaming: false });
  render({ request: approval("d1") });
  await nextFrame();
  expect(region().textContent).toBe("Response finished Approval needed: Allow bash?");
});

it("announces in Chinese", async () => {
  setLocale("zh");
  current = idle;
  render({ streaming: true });
  render({ streaming: false, plan: "p1", request: approval("d1") });
  await nextFrame();
  expect(region().textContent).toBe("回复已完成 计划已就绪 需要审批：允许 bash？");
});

it("reads each notice, the same text again too, but not one from before a chat switch", async () => {
  current = idle;
  render({});
  render({ notice: { text: "Reply 3 of 7" } });
  await nextFrame();
  expect(region().textContent).toBe("Reply 3 of 7");

  const log = record();
  render({ notice: { text: "Reply 3 of 7" } });
  await nextFrame();
  expect(log.texts).toEqual(["", "Reply 3 of 7"]);

  render({ sessionKey: "s2" });
  render({ streaming: true });
  await nextFrame();
  expect(log.texts).toEqual(["", "Reply 3 of 7"]);
  log.stop();
});
