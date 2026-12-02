import { afterEach, describe, expect, it, vi } from "vitest";

import type { PiEvent } from "../lib/pi-types";
import { reduceEvent, reduceExit, type ChatSession } from "./session-reducer";

function session(extra: Partial<ChatSession> = {}): ChatSession {
  return {
    key: "s",
    appId: "s",
    cwd: "/work",
    name: "",
    firstMessage: "",
    entries: [],
    live: null,
    runs: {},
    streaming: true,
    compacting: false,
    status: "ready",
    models: [],
    thinkingLevels: [],
    autoCompaction: true,
    draft: "",
    commands: [],
    queues: { steering: [], followUp: [] },
    attachments: [],
    dialogs: [],
    statuses: {},
    widgets: {},
    startedAt: 0,
    ...extra,
  };
}

const retryStart: PiEvent = {
  type: "auto_retry_start",
  attempt: 2,
  maxAttempts: 3,
  delayMs: 4000,
  errorMessage: "529 overloaded",
};

afterEach(() => {
  vi.useRealTimers();
});

describe("session reducer", () => {
  it("replaces both queues on queue_update", () => {
    const cur = session({ queues: { steering: ["old"], followUp: ["old"] } });
    const next = reduceEvent(cur, { type: "queue_update", steering: ["a", "b"], followUp: [] });
    expect(next.queues).toEqual({ steering: ["a", "b"], followUp: [] });
    expect(cur.queues).toEqual({ steering: ["old"], followUp: ["old"] });
  });

  it("keeps the attempt, the error, and when the next try starts", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const next = reduceEvent(session({ error: "529 overloaded" }), retryStart);
    expect(next.retry).toEqual({
      attempt: 2,
      maxAttempts: 3,
      message: "529 overloaded",
      retryAt: 14_000,
    });
    // The retry row shows the error; the banner does not repeat it.
    expect(next.error).toBeUndefined();
  });

  it("clears the retry after a success and reports a final failure", () => {
    const retrying = reduceEvent(session(), retryStart);
    expect(reduceEvent(retrying, { type: "auto_retry_end", success: true })).toMatchObject({
      retry: undefined,
      error: undefined,
    });
    expect(
      reduceEvent(retrying, { type: "auto_retry_end", success: false, finalError: "gave up" }),
    ).toMatchObject({ retry: undefined, error: "gave up" });
  });

  it("does not show Retry cancelled after the user stopped the retry", () => {
    const cancelling = { ...reduceEvent(session(), retryStart), retryCancelling: true };
    const next = reduceEvent(cancelling, {
      type: "auto_retry_end",
      success: false,
      finalError: "Retry cancelled",
    });
    expect(next.error).toBeUndefined();
    expect(next.retry).toBeUndefined();
    expect(next.retryCancelling).toBeUndefined();
  });

  it("reports a real failure after a cancel that came too late", () => {
    // Stop retrying was pressed, but pi had already started the next attempt.
    let cur: ChatSession = { ...reduceEvent(session(), retryStart), retryCancelling: true };
    cur = reduceEvent(cur, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: "401 invalid key",
      },
    } as PiEvent);
    cur = reduceEvent(cur, {
      type: "auto_retry_end",
      success: false,
      finalError: "401 invalid key",
    });
    expect(cur.error).toBe("401 invalid key");
    expect(cur.retryCancelling).toBeUndefined();
  });

  it("forgets a cancel when the next attempt's retry starts", () => {
    const cancelling = { ...reduceEvent(session(), retryStart), retryCancelling: true };
    const next = reduceEvent(cancelling, { ...retryStart, attempt: 3 } as PiEvent);
    expect(next.retryCancelling).toBeUndefined();
    expect(next.retry?.attempt).toBe(3);
  });

  it("keeps an unrelated error when a retry starts", () => {
    const next = reduceEvent(session({ error: "my-ext.ts: boom" }), retryStart);
    expect(next.error).toBe("my-ext.ts: boom");
    expect(next.retry?.message).toBe("529 overloaded");
  });

  it("clears the retry when the run settles", () => {
    const retrying = { ...reduceEvent(session(), retryStart), retryCancelling: true };
    const next = reduceEvent(retrying, { type: "agent_settled" } as PiEvent);
    expect(next).toMatchObject({ streaming: false, retry: undefined, retryCancelling: undefined });
  });

  it("drops the queue, the retry, and pending requests when pi exits", () => {
    const cur = session({
      queues: { steering: ["a"], followUp: ["b"] },
      retry: { attempt: 1, maxAttempts: 3, retryAt: 0 },
      retryCancelling: true,
      dialogs: [{ type: "extension_ui_request", id: "d", method: "confirm", title: "Run?" }],
      error: "earlier",
    });
    expect(reduceExit(cur)).toMatchObject({
      status: "exited",
      streaming: false,
      dialogs: [],
      queues: { steering: [], followUp: [] },
      retry: undefined,
      retryCancelling: undefined,
      error: "earlier",
    });
    expect(reduceExit(cur, "pi crashed").error).toBe("pi crashed");
  });
});
