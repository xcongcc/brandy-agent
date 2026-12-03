import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Event, SessionInfo } from "../mygo";
import { clearUiErrors, uiErrors } from "../lib/ui-errors";
import { startAgentEvents, useChat } from "../store/chat";
import { installGlobalErrorHandlers, renderRoot } from "./root";

const control = vi.hoisted(() => ({ fail: false }));
const mocks = vi.hoisted(() => ({
  listener: null as ((ev: Event) => void) | null,
  onAgentEvent: vi.fn(),
  startSession: vi.fn(),
  getModels: vi.fn(async () => []),
  getThinkingLevels: vi.fn(async () => []),
  getCommands: vi.fn(async () => ({ commands: [] })),
  getStats: vi.fn(async () => null),
  getEntries: vi.fn(async () => []),
  readSession: vi.fn(async () => ({ entries: [], name: "", firstMessage: "" })),
}));

vi.mock("../lib/api", () => ({ api: mocks, insideShell: false }));
vi.mock("./App", () => ({
  App: () => {
    if (control.fail) throw new Error("App failed");
    const session = useChat((state) => state.sessions["root-test"]);
    return createElement("p", null, `status: ${session?.statuses.probe ?? "none"}`);
  },
}));

function info(id: string): SessionInfo {
  return {
    id,
    piSessionId: id,
    file: `/sessions/${id}.jsonl`,
    cwd: "/work",
    name: "Session",
    model: null,
    thinkingLevel: "medium",
    streaming: false,
    compacting: false,
    autoCompaction: true,
    messageCount: 0,
    startedAt: new Date().toISOString(),
  };
}

let root: Root | null = null;
let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  clearUiErrors();
  mocks.onAgentEvent.mockImplementation((listener: (ev: Event) => void) => {
    mocks.listener = listener;
    return () => {};
  });
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  consoleError.mockRestore();
  vi.unstubAllGlobals();
});

describe("renderRoot", () => {
  it("keeps applying pi events while the root fallback shows, then recovers", async () => {
    mocks.startSession.mockResolvedValueOnce(info("root-test"));
    await useChat.getState().startNew({ cwd: "/work" });

    control.fail = true;
    const container = document.createElement("div");
    document.body.append(container);
    await act(async () => {
      root = renderRoot(container);
    });
    expect(container.textContent).toContain("brandy hit an interface error");
    expect(container.textContent).toContain("open chats keep running");
    // One log per catch: the boundary's, not React's default report as well.
    expect(consoleError).toHaveBeenCalledExactlyOnceWith("[ui-error:root]", expect.any(Error));
    expect(uiErrors()).toHaveLength(1);
    expect(uiErrors()[0]?.region).toBe("root");

    // The App is unmounted now; the subscription lives outside React.
    expect(mocks.onAgentEvent).toHaveBeenCalledTimes(1);
    await act(async () =>
      mocks.listener!({
        sessionId: "root-test",
        kind: "extension-ui",
        raw: {
          type: "extension_ui_request",
          id: "status-1",
          method: "setStatus",
          statusKey: "probe",
          statusText: "arrived during the fallback",
        },
      }),
    );
    expect(useChat.getState().sessions["root-test"]?.statuses.probe).toBe(
      "arrived during the fallback",
    );

    control.fail = false;
    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    );
    await act(async () => retry!.click());
    expect(container.textContent).toBe("status: arrived during the fallback");

    // Subscribing again reuses the page's subscription.
    startAgentEvents();
    expect(mocks.onAgentEvent).toHaveBeenCalledTimes(1);
  });
});

describe("installGlobalErrorHandlers", () => {
  function dispatchError(init: ErrorEventInit) {
    window.dispatchEvent(new ErrorEvent("error", init));
  }

  it("skips only the exact ResizeObserver notices that carry no error", () => {
    installGlobalErrorHandlers();
    dispatchError({ message: "ResizeObserver loop completed with undelivered notifications." });
    dispatchError({ message: "ResizeObserver loop limit exceeded" });
    expect(uiErrors()).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("still records near-miss messages and real errors", () => {
    installGlobalErrorHandlers();
    dispatchError({ message: "ResizeObserver loop completed with undelivered notifications" });
    dispatchError({
      message: "ResizeObserver loop limit exceeded",
      error: new Error("ResizeObserver loop limit exceeded"),
    });
    dispatchError({ message: "Uncaught TypeError: x is undefined", error: new TypeError("x") });
    expect(uiErrors().map((record) => [record.region, record.count])).toEqual([
      ["window", 1],
      ["window", 1],
      ["window", 1],
    ]);
    expect(consoleError).toHaveBeenCalledTimes(3);
  });
});
