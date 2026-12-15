import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import { SessionErrorBanner } from "./SessionErrorBanner";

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

type Props = Parameters<typeof SessionErrorBanner>[0];

function render(props: Partial<Props>) {
  const full: Props = {
    error: "boom",
    busy: false,
    onCompact: vi.fn(),
    onDismiss: vi.fn(),
    onClose: vi.fn(),
    ...props,
  };
  act(() => root.render(createElement(SessionErrorBanner, full)));
  return full;
}

function buttons(): string[] {
  return [...host.querySelectorAll("button")].map((b) => b.textContent ?? "");
}

function button(name: string): HTMLButtonElement {
  const match = [...host.querySelectorAll("button")].find((b) => b.textContent === name);
  if (!match) throw new Error(`no button ${name}`);
  return match;
}

it("offers Close for an error the chat cannot act on", () => {
  const props = render({ error: "pi exited" });
  expect(buttons()).toEqual(["Close"]);
  act(() => button("Close").click());
  expect(props.onClose).toHaveBeenCalled();
});

it("offers Compact context and Dismiss for a failed reply, without closing the session", () => {
  const props = render({ error: "prompt is too long", source: "reply" });
  expect(host.textContent).toContain("prompt is too long");
  expect(buttons()).toEqual(["Compact context", "Dismiss"]);
  act(() => button("Compact context").click());
  act(() => button("Dismiss").click());
  expect(props.onCompact).toHaveBeenCalled();
  expect(props.onDismiss).toHaveBeenCalled();
  expect(props.onClose).not.toHaveBeenCalled();
});

it("explains a failed overflow recovery", () => {
  render({
    error:
      "Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.",
    source: "overflow",
  });
  expect(host.textContent).toContain("still too long for the model after pi compacted it");
  expect(buttons()).toEqual(["Compact context", "Dismiss"]);
});

it("offers no compaction when there is nothing to compact", () => {
  render({ error: "Compaction failed: Already compacted", source: "compaction" });
  expect(host.textContent).toContain("already compacted");
  expect(buttons()).toEqual(["Dismiss"]);
});

it("waits with Compact context while pi is busy", () => {
  render({ error: "e", source: "reply", busy: true });
  expect(button("Compact context").disabled).toBe(true);
});

describe("focus", () => {
  let composer: HTMLTextAreaElement;
  let props: Props;

  // Renders the banner, or nothing once its error is cleared, like App does.
  function show(next: Partial<Props> | null) {
    if (next === null) {
      act(() => root.render(null));
      return;
    }
    props = { ...props, ...next };
    act(() => root.render(createElement(SessionErrorBanner, props)));
  }

  const nextFrame = () =>
    act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

  beforeEach(() => {
    const stage = document.createElement("div");
    stage.dataset.composerStage = "";
    composer = document.createElement("textarea");
    stage.append(composer);
    document.body.append(stage);
    props = {
      error: "prompt is too long",
      source: "reply",
      busy: false,
      onCompact: () => show({ busy: true }),
      onDismiss: () => show(null),
      onClose: vi.fn(),
    };
  });

  afterEach(() => {
    composer.parentElement?.remove();
  });

  it("moves to the composer when Dismiss hides the banner", async () => {
    show({});
    button("Dismiss").focus();
    act(() => button("Dismiss").click());
    await nextFrame();
    expect(host.querySelector("[data-session-error]")).toBeNull();
    expect(document.activeElement).toBe(composer);
  });

  it("moves to the composer before Compact context is disabled, and stays after success", async () => {
    show({});
    const compact = button("Compact context");
    compact.focus();
    act(() => compact.click());
    expect(compact.disabled).toBe(true);
    expect(document.activeElement).toBe(composer);
    // The compaction succeeded and cleared the error.
    show(null);
    await nextFrame();
    expect(document.activeElement).toBe(composer);
  });

  it("moves to the composer when the error is cleared while the banner holds focus", async () => {
    show({});
    button("Dismiss").focus();
    show(null);
    await nextFrame();
    expect(document.activeElement).toBe(composer);
  });

  it("leaves focus that is elsewhere alone", async () => {
    const other = document.createElement("button");
    document.body.append(other);
    show({});
    other.focus();
    show(null);
    await nextFrame();
    expect(document.activeElement).toBe(other);
    other.remove();
  });
});
