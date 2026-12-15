import { afterEach, describe, expect, it, vi } from "vitest";

import type { PiEvent } from "../lib/pi-types";
import {
  approvalAppended,
  assistantEnd,
  chatSession,
  compactionEnd,
  longHistory,
  noteAppended,
  toolEnd,
  toolResultEnd,
  toolStart,
  toolUpdate,
  userEnd,
} from "../lib/test-transcript";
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
      compacting: true,
      compactionReason: "threshold",
      compactionBlocksPrompt: true,
    });
    expect(reduceExit(cur)).toMatchObject({
      compacting: false,
      compactionReason: undefined,
      compactionBlocksPrompt: undefined,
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

// createTranscriptFolder relies on these: an appending event keeps every
// earlier entry object, and a tool event replaces only its own run.
describe("entries and runs the transcript fold relies on", () => {
  it("keeps every earlier entry object when an event appends", () => {
    let s = chatSession({ entries: longHistory(3) });
    for (const event of [
      userEnd("u", 1),
      assistantEnd(["c-new"], 2),
      toolResultEnd("c-new", 3),
      approvalAppended("ap", "c-new"),
      noteAppended("note", "n"),
      compactionEnd(10),
    ]) {
      const next = reduceEvent(s, event);
      expect(next.entries).toHaveLength(s.entries.length + 1);
      s.entries.forEach((entry, i) => expect(next.entries[i]).toBe(entry));
      s = next;
    }
  });

  it("replaces only the event's run on a tool event", () => {
    let s = chatSession();
    s = reduceEvent(s, toolStart("c1"));
    s = reduceEvent(s, toolStart("c2"));
    for (const event of [toolUpdate("c2", "part"), toolEnd("c2", "done")]) {
      const next = reduceEvent(s, event);
      expect(next.runs["c1"]).toBe(s.runs["c1"]);
      expect(next.runs["c2"]).not.toBe(s.runs["c2"]);
      expect(next.entries).toBe(s.entries);
      s = next;
    }
  });
});

describe("compaction and context overflow", () => {
  const failedReply: PiEvent = {
    type: "message_end",
    message: {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: "prompt is too long: 213462 tokens > 200000 maximum",
      timestamp: 5,
    },
  };
  const usage = { tokens: 190_000, contextWindow: 200_000, percent: 95 };
  const compacted: PiEvent = {
    type: "compaction_end",
    reason: "manual",
    result: { summary: "s", tokensBefore: 190_000, firstKeptEntryId: "a" },
  };

  it("marks a failed reply's error as a reply error", () => {
    expect(reduceEvent(session(), failedReply)).toMatchObject({
      error: "prompt is too long: 213462 tokens > 200000 maximum",
      errorSource: "reply",
    });
  });

  it("clears a reply error when pi starts overflow recovery and shows the reason", () => {
    let s = reduceEvent(session(), failedReply);
    s = reduceEvent(s, { type: "compaction_start", reason: "overflow" });
    expect(s).toMatchObject({ compacting: true, compactionReason: "overflow" });
    expect(s.error).toBeUndefined();
    expect(s.errorSource).toBeUndefined();
  });

  it("keeps a reply error while a threshold compaction runs", () => {
    let s = reduceEvent(session(), failedReply);
    s = reduceEvent(s, { type: "compaction_start", reason: "threshold" });
    expect(s).toMatchObject({ compactionReason: "threshold", errorSource: "reply" });
  });

  it("shows the bridge's compaction at brandy's threshold as a threshold compaction", () => {
    const s = reduceEvent(session({ statuses: { "brandy-agent:compaction": "80" } }), {
      type: "compaction_start",
      reason: "manual",
    });
    expect(s).toMatchObject({ compactionReason: "threshold", compactionBlocksPrompt: true });
    const done = reduceEvent(s, compacted);
    expect(done.compactionReason).toBeUndefined();
    expect(done.compactionBlocksPrompt).toBeUndefined();
    const failed = reduceEvent(s, { type: "compaction_end", reason: "manual", aborted: true });
    expect(failed.compactionBlocksPrompt).toBeUndefined();
  });

  it("marks only a manual-path compaction as blocking prompts", () => {
    const manual = reduceEvent(session(), { type: "compaction_start", reason: "manual" });
    expect(manual).toMatchObject({ compactionReason: "manual", compactionBlocksPrompt: true });
    for (const reason of ["threshold", "overflow"]) {
      const s = reduceEvent(session({ statuses: { "brandy-agent:compaction": "80" } }), {
        type: "compaction_start",
        reason,
      });
      expect(s.compactionReason).toBe(reason);
      expect(s.compactionBlocksPrompt).toBeUndefined();
    }
  });

  it("clears a stale reply, overflow, or compaction error after a successful compaction", () => {
    for (const errorSource of ["reply", "overflow", "compaction"] as const) {
      const s = reduceEvent(
        session({ error: "old", errorSource, compacting: true, compactionReason: "manual" }),
        compacted,
      );
      expect(s.error, errorSource).toBeUndefined();
      expect(s.errorSource, errorSource).toBeUndefined();
      expect(s.compacting).toBe(false);
      expect(s.compactionReason).toBeUndefined();
      expect(s.entries.at(-1)).toMatchObject({ type: "compaction", tokensBefore: 190_000 });
    }
  });

  it("keeps an error that compaction cannot fix", () => {
    const s = reduceEvent(session({ error: "ext.ts: boom" }), compacted);
    expect(s.error).toBe("ext.ts: boom");
  });

  it("drops the context size after a compaction until pi reports a new one", () => {
    const s = reduceEvent(session({ stats: { cost: 1, contextUsage: usage } }), compacted);
    expect(s.stats).toEqual({
      cost: 1,
      contextUsage: { tokens: null, contextWindow: 200_000, percent: null },
    });
    expect(reduceEvent(session(), compacted).stats).toBeUndefined();
  });

  it("reports a failed overflow recovery as an overflow error", () => {
    const message =
      "Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.";
    const s = reduceEvent(session({ compacting: true, compactionReason: "overflow" }), {
      type: "compaction_end",
      reason: "overflow",
      aborted: false,
      errorMessage: message,
    });
    expect(s).toMatchObject({ error: message, errorSource: "overflow", compacting: false });
    expect(s.compactionReason).toBeUndefined();
  });

  it("reports a failed manual or threshold compaction as a compaction error", () => {
    for (const reason of ["manual", "threshold"]) {
      const s = reduceEvent(session(), {
        type: "compaction_end",
        reason,
        errorMessage: "Compaction failed: Nothing to compact (session too small)",
      });
      expect(s.errorSource, reason).toBe("compaction");
    }
  });

  it("reports an aborted compaction", () => {
    const s = reduceEvent(session(), { type: "compaction_end", reason: "manual", aborted: true });
    expect(s).toMatchObject({ error: "compaction aborted", errorSource: "compaction" });
  });

  it("marks an exhausted retry as a reply error and a new run clears it", () => {
    let s = reduceEvent(session(), { type: "auto_retry_end", success: false, finalError: "529" });
    expect(s).toMatchObject({ error: "529", errorSource: "reply" });
    s = reduceEvent(s, { type: "agent_start" });
    expect(s.error).toBeUndefined();
    expect(s.errorSource).toBeUndefined();
  });

  it("gives an extension error no source, so it is not cleared by compaction", () => {
    const s = reduceEvent(session({ error: "old", errorSource: "reply" }), {
      type: "extension_error",
      extensionPath: "ext.ts",
      error: "boom",
    });
    expect(s.errorSource).toBeUndefined();
  });

  it("stops compacting when pi exits and drops the source of an earlier error", () => {
    const cur = session({
      compacting: true,
      compactionReason: "manual",
      error: "e",
      errorSource: "reply",
    });
    const exited = reduceExit(cur);
    expect(exited).toMatchObject({ compacting: false, compactionReason: undefined, error: "e" });
    expect(exited.errorSource).toBeUndefined();
    expect(reduceExit(cur, "pi crashed")).toMatchObject({ error: "pi crashed" });
    expect(reduceExit(cur, "pi crashed").errorSource).toBeUndefined();
  });
});

describe("context edits", () => {
  const edit = (id: string, targetId: string, replacement: unknown = null): PiEvent => ({
    type: "entry_appended",
    entry: { id, type: "context_edit", targetId, replacement },
  });

  it("appends an edit of a loaded entry", () => {
    const s = reduceEvent(chatSession({ entries: longHistory(1) }), edit("x", "f0"));
    expect(s.entries.at(-1)).toMatchObject({ id: "x", targetId: "f0", replacement: null });
    expect(s.rereadAfterRun).toBeUndefined();
  });

  it("asks for a read after the run when the target has only a live id", () => {
    let s = reduceEvent(chatSession(), {
      type: "message_end",
      message: {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: "e",
        timestamp: 9,
      },
    });
    s = reduceEvent(s, edit("x", "persisted-id"));
    expect(s.rereadAfterRun).toBe(true);
    expect(s.entries.at(-1)?.type).toBe("context_edit");
  });

  it("ignores a repeated edit and one without a target", () => {
    const s = reduceEvent(chatSession({ entries: longHistory(1) }), edit("x", "f0"));
    expect(reduceEvent(s, edit("x", "f0"))).toBe(s);
    expect(reduceEvent(s, edit("y", ""))).toBe(s);
  });
});

describe("deletion records", () => {
  it("keeps a deletion record that pi appends and ignores a repeat", () => {
    const record: PiEvent = {
      type: "entry_appended",
      entry: { id: "d1", type: "custom", customType: "brandy-agent-delete", data: { ids: ["f0"] } },
    };
    const s = reduceEvent(chatSession({ entries: longHistory(1) }), record);
    expect(s.entries.at(-1)).toMatchObject({ id: "d1", customType: "brandy-agent-delete" });
    expect(reduceEvent(s, record)).toBe(s);
  });

  it("keeps a slim record that pi appends", () => {
    const record: PiEvent = {
      type: "entry_appended",
      entry: { id: "s1", type: "custom", customType: "brandy-agent-slim", data: { ids: ["f0"] } },
    };
    const s = reduceEvent(chatSession({ entries: longHistory(1) }), record);
    expect(s.entries.at(-1)).toMatchObject({ id: "s1", customType: "brandy-agent-slim" });
  });
});
