import { describe, expect, it } from "vitest";

import type { Entry } from "../mygo";
import type { AgentMessage } from "./pi-types";
import { normalizeUsage } from "./pi-types";
import {
  buildTranscript,
  createTranscriptFolder,
  foldEntries,
  applyMarks,
  createRowMarker,
  rowMarks,
  liveItem,
  toolTarget,
  type ChatItem,
  type LiveAssistant,
  type ToolRunView,
} from "./transcript";
import { countingEntries } from "./test-transcript";

function entry(id: string, message: AgentMessage): Entry {
  return { id, type: "message", role: (message as { role: string }).role, message };
}

describe("Auto approval badges", () => {
  const approval = (toolCallId: string, cached = false): Entry => ({
    id: `ap-${toolCallId}-${cached}`,
    type: "custom",
    customType: "brandy-agent-approval",
    data: { toolCallId, tool: "bash", risk: "low", reason: "Runs tests.", model: "p/m", cached },
  });
  const call = (id: string) =>
    entry(`a-${id}`, {
      role: "assistant",
      content: [{ type: "toolCall", id, name: "bash", arguments: { command: "bun test" } }],
    });

  it("joins approval entries to their tool cards when a session is read again", () => {
    const entries: Entry[] = [
      entry("u", { role: "user", content: "Run the tests" }),
      call("c1"),
      approval("c1"),
      call("c2"),
      approval("c2", true),
      call("c3"),
    ];
    const items = buildTranscript(entries, null);
    const tools = items.flatMap((item) =>
      item.kind === "assistant" ? item.blocks.filter((block) => block.kind === "tool") : [],
    );
    expect(tools.map((tool) => tool.kind === "tool" && tool.approval)).toEqual([
      { toolCallId: "c1", reason: "Runs tests.", model: "p/m", cached: false },
      { toolCallId: "c2", reason: "Runs tests.", model: "p/m", cached: true },
      undefined,
    ]);
    // The entries add no rows of their own.
    expect(items.map((item) => item.kind)).toEqual(["user", "assistant", "assistant", "assistant"]);
  });

  it("ignores malformed approval entries", () => {
    const items = buildTranscript(
      [
        call("c1"),
        { id: "x", type: "custom", customType: "brandy-agent-approval", data: { reason: "x" } },
      ],
      null,
    );
    expect(items[0]?.kind === "assistant" && items[0].blocks[0]).toMatchObject({
      kind: "tool",
      approval: undefined,
    });
  });
});

describe("buildTranscript", () => {
  it("pairs tool calls with results and does not duplicate the result row", () => {
    const entries: Entry[] = [
      entry("u", { role: "user", content: "Fix it" }),
      entry("a", {
        role: "assistant",
        content: [
          { type: "text", text: "Looking" },
          { type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } },
        ],
      }),
      entry("r", {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "bash",
        content: [{ type: "text", text: "a.ts\n" }],
        isError: false,
      }),
    ];
    const items = buildTranscript(entries, null);
    expect(items.map((i) => i.kind)).toEqual(["user", "assistant"]);
    const assistant = items[1];
    if (assistant?.kind !== "assistant") throw new Error("missing assistant");
    const tool = assistant.blocks.find((b) => b.kind === "tool");
    expect(tool?.kind).toBe("tool");
    if (tool?.kind === "tool") {
      expect(tool.result?.text).toBe("a.ts\n");
      expect(toolTarget(tool.name, tool.args)).toBe("ls");
    }
  });

  it("renders an orphan tool result as its own row", () => {
    const entries: Entry[] = [
      entry("r", {
        role: "toolResult",
        toolCallId: "missing",
        toolName: "read",
        content: [{ type: "text", text: "x" }],
        isError: true,
      }),
    ];
    const items = buildTranscript(entries, null);
    expect(items).toHaveLength(1);
    expect(items[0]?.kind).toBe("tool");
  });

  it("includes live tool blocks and compaction entries", () => {
    const entries: Entry[] = [
      { id: "cmp", type: "compaction", summary: "older work", tokensBefore: 50000 },
    ];
    const items = buildTranscript(entries, {
      startedAt: 1,
      blocks: [{ kind: "tool", id: "c1", name: "read", args: { path: "a.ts" } }],
    });
    expect(items.map((i) => i.kind)).toEqual(["compaction", "assistant"]);
  });

  it("renders background task notifications instead of raw XML", () => {
    const raw = [
      "<background-task-notification>",
      "<task-name>Build</task-name>",
      "<status>failed</status>",
      "<exit-code>1</exit-code>",
      "<error>Exited with code 1</error>",
      "</background-task-notification>",
    ].join("");
    const items = buildTranscript(
      [
        {
          id: "n1",
          type: "custom_message",
          customType: "background-task-notification",
          message: raw,
          data: { name: "Build", status: "failed", exitCode: 1, error: "Exited with code 1" },
        },
        {
          id: "n2",
          type: "custom_message",
          customType: "background-task-notification",
          message:
            "<background-task-notification><task-name>Docs &amp; site</task-name><status>killed</status></background-task-notification>",
        },
      ],
      null,
    );
    expect(items).toMatchObject([
      {
        kind: "notification",
        name: "Build",
        status: "failed",
        exitCode: 1,
        error: "Exited with code 1",
      },
      { kind: "notification", name: "Docs & site", status: "killed" },
    ]);
  });

  it("shows an approved plan as a marker, never as the model input", () => {
    const execute = {
      role: "custom",
      customType: "brandy-agent-plan-execute",
      content: "The user approved the plan above.",
      display: true,
      timestamp: 2,
    } as AgentMessage;
    const items = buildTranscript(
      [
        {
          id: "x1",
          type: "custom_message",
          customType: "brandy-agent-plan-execute",
          message: "The user approved the plan above.",
        },
        // The same message during the run, before the file is read again.
        entry("x2", execute),
      ],
      null,
    );
    expect(items).toEqual([
      { kind: "plan-approved", id: "x1" },
      { kind: "plan-approved", id: "x2" },
    ]);
  });

  it("shows the edited plan and the notes of a reviewed approval", () => {
    const details = { planEntryId: "a1", plan: "1. Edited", notes: "Keep the API" };
    const execute = {
      role: "custom",
      customType: "brandy-agent-plan-execute",
      content: "The user approved the plan above. …",
      display: true,
      details,
      timestamp: 2,
    } as AgentMessage;
    const items = buildTranscript(
      [
        // Go passes a custom message's details as `data`.
        {
          id: "x1",
          type: "custom_message",
          customType: "brandy-agent-plan-execute",
          message: "…",
          data: details,
        },
        entry("x2", execute),
        // Blank or malformed fields are left out.
        {
          id: "x3",
          type: "custom_message",
          customType: "brandy-agent-plan-execute",
          message: "…",
          data: { planEntryId: "a1", plan: " ", notes: 3 },
        },
      ],
      null,
    );
    expect(items).toEqual([
      { kind: "plan-approved", id: "x1", plan: "1. Edited", notes: "Keep the API" },
      { kind: "plan-approved", id: "x2", plan: "1. Edited", notes: "Keep the API" },
      { kind: "plan-approved", id: "x3" },
    ]);
  });

  it("renders pi's custom_message content as a note", () => {
    const items = buildTranscript(
      [
        { id: "cm", type: "custom_message", message: "<task>failed</task>" },
        {
          id: "cm2",
          type: "custom_message",
          message: { role: "custom", content: [{ type: "text", text: "legacy note" }] },
        },
      ],
      null,
    );
    expect(items).toMatchObject([
      { kind: "note", text: "<task>failed</task>" },
      { kind: "note", text: "legacy note" },
    ]);
  });
});

describe("foldEntries and liveItem", () => {
  const history: Entry[] = [
    entry("u", { role: "user", content: "Run the tests" }),
    entry("a", {
      role: "assistant",
      content: [
        { type: "text", text: "Running" },
        { type: "toolCall", id: "c1", name: "bash", arguments: { command: "bun test" } },
      ],
    }),
    entry("r", {
      role: "toolResult",
      toolCallId: "c1",
      toolName: "bash",
      content: [{ type: "text", text: "1 passed" }],
      isError: false,
    }),
  ];

  // The App keeps `foldEntries` while only the live tail changes.
  function compose(
    entries: Entry[],
    live: LiveAssistant | null,
    runs: Record<string, ToolRunView>,
  ) {
    const folded = foldEntries(entries, runs);
    const tail = liveItem(live, folded.results, runs);
    return tail ? [...folded.items, tail] : folded.items;
  }

  it("matches buildTranscript while live text streams on unchanged history", () => {
    const folded = foldEntries(history, {});
    for (const text of ["", "Th", "The tests pass"]) {
      const live: LiveAssistant = { startedAt: 7, blocks: [{ kind: "text", text }] };
      const tail = liveItem(live, folded.results, {});
      const items = tail ? [...folded.items, tail] : folded.items;
      expect(items).toEqual(buildTranscript(history, live, {}));
    }
    expect(liveItem(null, folded.results, {})).toBeNull();
    expect(liveItem({ startedAt: 7, blocks: [] }, folded.results, {})).toBeNull();
  });

  it("gives a live tool block its settled result and run", () => {
    const runs: Record<string, ToolRunView> = {
      c1: { id: "c1", name: "bash", args: {}, text: "1 passed", running: false },
    };
    const live: LiveAssistant = {
      startedAt: 9,
      blocks: [{ kind: "tool", id: "c1", name: "bash", args: { command: "bun test" } }],
    };
    const items = compose(history, live, runs);
    expect(items).toEqual(buildTranscript(history, live, runs));
    const tail = items.at(-1);
    if (tail?.kind !== "assistant") throw new Error("missing live row");
    expect(tail.blocks[0]).toMatchObject({
      kind: "tool",
      result: { text: "1 passed" },
      run: { running: false },
    });
  });

  it("refolds new entries and a runs change into the settled tool block", () => {
    const next: Entry[] = [
      ...history,
      entry("a2", {
        role: "assistant",
        content: [{ type: "toolCall", id: "c2", name: "read", arguments: { path: "a.ts" } }],
      }),
    ];
    const live: LiveAssistant = { startedAt: 11, blocks: [{ kind: "text", text: "next" }] };
    expect(compose(next, live, {})).toEqual(buildTranscript(next, live, {}));

    const runs: Record<string, ToolRunView> = {
      c2: { id: "c2", name: "read", args: { path: "a.ts" }, text: "partial", running: true },
    };
    const items = compose(next, live, runs);
    expect(items).toEqual(buildTranscript(next, live, runs));
    const settled = items.find((item) => item.id === "a2");
    if (settled?.kind !== "assistant") throw new Error("missing settled row");
    expect(settled.blocks[0]).toMatchObject({
      kind: "tool",
      run: { text: "partial", running: true },
    });
  });
});

describe("normalizeUsage", () => {
  it("fills a missing cost and total", () => {
    const usage = normalizeUsage({ input: 2, output: 3 });
    expect(usage?.totalTokens).toBe(5);
    expect(usage?.cost.total).toBe(0);
  });
  it("returns undefined for missing usage", () => {
    expect(normalizeUsage(undefined)).toBeUndefined();
  });
});

describe("context edits", () => {
  const edit = (id: string, targetId: string, replacement: unknown = null): Entry => ({
    id,
    type: "context_edit",
    targetId,
    replacement,
  });
  const failed = entry("a", {
    role: "assistant",
    content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "big.log" } }],
    stopReason: "error",
    errorMessage: "prompt is too long",
  });
  const history: Entry[] = [
    entry("u", { role: "user", content: "Read the log" }),
    failed,
    entry("r", {
      role: "toolResult",
      toolCallId: "c2",
      toolName: "read",
      content: [{ type: "text", text: "orphan result" }],
    }),
  ];

  it("marks the rows whose entries pi removed or replaced in the model context", () => {
    const items = foldEntries([
      ...history,
      edit("e1", "a"),
      edit("e2", "r"),
      edit("e3", "u", { content: "Read the log, briefly" }),
    ]).items;
    expect(items.map((item) => [item.id, "contextEdit" in item ? item.contextEdit : "-"])).toEqual([
      ["u", "replaced"],
      ["a", "removed"],
      ["r", "removed"],
    ]);
  });

  it("uses the latest edit of a target", () => {
    const items = foldEntries([
      ...history,
      edit("e1", "a"),
      edit("e2", "a", { content: "x" }),
    ]).items;
    expect(items.find((item) => item.id === "a")).toMatchObject({ contextEdit: "replaced" });
  });

  it("leaves rows without an edit unmarked and adds no row for the edit", () => {
    const items = foldEntries(history).items;
    expect(items.every((item) => !("contextEdit" in item) || item.contextEdit === undefined)).toBe(
      true,
    );
    expect(foldEntries([...history, edit("e1", "a")]).items).toHaveLength(items.length);
  });

  it("folds an appended edit like the whole history", () => {
    const folder = createTranscriptFolder();
    folder.fold(history, {});
    const next = [...history, edit("e1", "a")];
    expect(folder.fold(next, {}).items).toEqual(foldEntries(next).items);
  });
});

describe("deleted messages", () => {
  const user = (id: string, text: string) => entry(id, { role: "user", content: text });
  const reply = (id: string, text: string) =>
    entry(id, { role: "assistant", content: [{ type: "text", text }] });
  const record = (id: string, data: unknown): Entry => ({
    id,
    type: "custom",
    customType: "brandy-agent-delete",
    data,
  });
  const edit = (id: string, targetId: string): Entry => ({
    id,
    type: "context_edit",
    targetId,
    replacement: null,
  });
  const base = () => [
    user("u1", "one"),
    reply("a1", "first"),
    user("u2", "two"),
    reply("a2", "second"),
  ];

  it("folds a deleted turn into one row that can be undone until pi applies it", () => {
    const items = buildTranscript([...base(), record("d1", { ids: ["u1", "a1"] })], null);
    expect(items.map((item) => item.kind)).toEqual(["deleted", "user", "assistant"]);
    const group = items[0]!;
    expect(group.kind === "deleted" && group.state).toBe("pending");
    expect(group.kind === "deleted" && group.rows.map((row) => row.id)).toEqual(["u1", "a1"]);

    const applied = buildTranscript(
      [...base(), record("d1", { ids: ["u1", "a1"] }), edit("e1", "u1"), edit("e2", "a1")],
      null,
    );
    expect(applied[0]!.kind === "deleted" && applied[0]!.state).toBe("permanent");
  });

  it("restores whole records and treats a later compaction as permanent", () => {
    const undone = buildTranscript(
      [...base(), record("d1", { ids: ["u2", "a2"] }), record("d2", { restore: ["a2"] })],
      null,
    );
    expect(undone.map((item) => item.kind)).toEqual(["user", "assistant", "user", "assistant"]);
    const compacted = buildTranscript(
      [
        ...base(),
        record("d1", { ids: ["a1"] }),
        { id: "c", type: "compaction", summary: "s", firstKeptEntryId: "a1" },
      ],
      null,
    );
    const group = compacted.find((item) => item.kind === "deleted");
    expect(group?.kind === "deleted" && group.state).toBe("permanent");
  });

  it("marks rows a compaction summarized", () => {
    const items = buildTranscript(
      [...base(), { id: "c", type: "compaction", summary: "s", firstKeptEntryId: "u2" }],
      null,
    );
    expect(
      items.flatMap((item) =>
        item.kind === "user" || item.kind === "assistant"
          ? [[item.id, Boolean(item.compacted)]]
          : [],
      ),
    ).toEqual([
      ["u1", true],
      ["a1", true],
      ["u2", false],
      ["a2", false],
    ]);
    // The kept entry is on an earlier page: everything loaded is kept.
    const kept = buildTranscript(
      [...base(), { id: "c", type: "compaction", summary: "s", firstKeptEntryId: "older" }],
      null,
    );
    expect(kept.some((item) => "compacted" in item && item.compacted)).toBe(false);
  });

  it("folds adjacent deletions into one row each, undone by one id", () => {
    const items = buildTranscript(
      [...base(), record("d1", { ids: ["u1", "a1"] }), record("d2", { ids: ["u2", "a2"] })],
      null,
    );
    expect(
      items.map((item) => (item.kind === "deleted" ? [item.restore, item.rows.length] : item.kind)),
    ).toEqual([
      ["u1", 2],
      ["u2", 2],
    ]);
  });

  it("reads only appended entries until one changes the marks", () => {
    const mark = createRowMarker();
    const entries = base();
    const first = mark(entries);
    const grown = [...entries, user("u3", "three")];
    const counted = countingEntries(grown);
    expect(mark(counted.entries)).toBe(first);
    expect(counted.reads()).toBeLessThanOrEqual(2);
    const deleted = [...grown, record("d1", { ids: ["a2"] })];
    expect(mark(deleted)).toEqual(rowMarks(deleted));
    expect(mark(deleted).deleted.get("a2")?.state).toBe("pending");
    const compacted: Entry[] = [
      ...deleted,
      { id: "c", type: "compaction", summary: "s", firstKeptEntryId: "u2" },
    ];
    expect(mark(compacted).deleted.get("a2")?.state).toBe("permanent");
    expect([...mark(compacted).compacted]).toEqual(["u1", "a1"]);
  });

  it("keeps the objects of groups and compacted rows while their rows are unchanged", () => {
    const entries: Entry[] = [
      ...base(),
      record("d1", { ids: ["u2"] }),
      { id: "c", type: "compaction", summary: "s", firstKeptEntryId: "u2" },
    ];
    const { items } = foldEntries(entries);
    const marks = rowMarks(entries);
    const copies = new WeakMap<ChatItem, ChatItem>();
    const first = applyMarks(items, marks, [], copies);
    expect(first.map((item) => item.kind)).toEqual([
      "user",
      "assistant",
      "deleted",
      "assistant",
      "compaction",
    ]);
    expect(first[0]!.kind === "user" && first[0]!.compacted).toBe(true);
    const again = applyMarks(items, marks, first, copies);
    expect(again.every((item, i) => item === first[i])).toBe(true);
    // A fresh fold has new rows, so the marked objects are new too.
    const refolded = applyMarks(foldEntries(entries).items, marks, first, copies);
    expect(refolded[0]).not.toBe(first[0]);
    expect(refolded[2]).not.toBe(first[2]);
  });
});
