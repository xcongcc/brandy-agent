import type { Entry } from "../mygo";
import type { ChatSession } from "../store/chat";
import type { AgentMessage, PiEvent } from "./pi-types";
import type { ChatItem, ToolRunView } from "./transcript";

// Fixtures for the transcript fold tests: a long synthetic history, events
// that the real session reducer applies, and proxies that count reads.

export function chatSession(extra: Partial<ChatSession> = {}): ChatSession {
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

function messageEntry(id: string, message: AgentMessage): Entry {
  return { id, type: "message", role: message.role, message, timestamp: "2026-01-01T00:00:00Z" };
}

export const callId = (turn: number) => `call-${turn}`;

/**
 * `turns` × (user, assistant with thinking, a preamble, and a tool call, its
 * tool result, final answer): 4 entries and 3 rows per turn.
 */
export function longHistory(turns = 500): Entry[] {
  const entries: Entry[] = [];
  for (let turn = 0; turn < turns; turn++) {
    entries.push(
      messageEntry(`u${turn}`, { role: "user", content: `Question ${turn}` }),
      messageEntry(`a${turn}`, {
        role: "assistant",
        content: [
          { type: "thinking", thinking: `Thinking about ${turn}` },
          { type: "text", text: `Let me check ${turn}.` },
          {
            type: "toolCall",
            id: callId(turn),
            name: "bash",
            arguments: { command: `ls ${turn}` },
          },
        ],
        stopReason: "toolUse",
      }),
      messageEntry(`r${turn}`, {
        role: "toolResult",
        toolCallId: callId(turn),
        toolName: "bash",
        content: [{ type: "text", text: `output ${turn}` }],
      }),
      messageEntry(`f${turn}`, {
        role: "assistant",
        content: [{ type: "text", text: `Answer ${turn}` }],
        stopReason: "stop",
      }),
    );
  }
  return entries;
}

export const userEnd = (text: string, timestamp: number): PiEvent => ({
  type: "message_end",
  message: { role: "user", content: text, timestamp },
});

export const assistantEnd = (calls: string[], timestamp: number, text = "Working"): PiEvent => ({
  type: "message_end",
  message: {
    role: "assistant",
    content: [
      { type: "text", text },
      ...calls.map((id) => ({
        type: "toolCall" as const,
        id,
        name: "bash",
        arguments: { command: `run ${id}` },
      })),
    ],
    stopReason: calls.length ? "toolUse" : "stop",
    timestamp,
  },
});

export const toolResultEnd = (id: string, timestamp: number, text = `result ${id}`): PiEvent => ({
  type: "message_end",
  message: {
    role: "toolResult",
    toolCallId: id,
    toolName: "bash",
    content: [{ type: "text", text }],
    timestamp,
  },
});

export const toolStart = (id: string): PiEvent => ({
  type: "tool_execution_start",
  toolCallId: id,
  toolName: "bash",
  args: { command: `run ${id}` },
});

export const toolUpdate = (id: string, text: string): PiEvent => ({
  type: "tool_execution_update",
  toolCallId: id,
  toolName: "bash",
  args: { command: `run ${id}` },
  partialResult: { content: [{ type: "text", text }] },
});

export const toolEnd = (id: string, text: string): PiEvent => ({
  type: "tool_execution_end",
  toolCallId: id,
  toolName: "bash",
  result: { content: [{ type: "text", text }] },
  isError: false,
  durationMs: 5,
});

export const approvalAppended = (entryId: string, id: string): PiEvent => ({
  type: "entry_appended",
  entry: {
    id: entryId,
    type: "custom",
    customType: "brandy-agent-approval",
    data: { toolCallId: id, tool: "bash", risk: "low", reason: "Reads files.", model: "p/m" },
  },
});

export const noteAppended = (entryId: string, text: string): PiEvent => ({
  type: "entry_appended",
  entry: { id: entryId, type: "custom_message", customType: "note", message: text },
});

export const compactionEnd = (tokensBefore: number): PiEvent => ({
  type: "compaction_end",
  reason: "threshold",
  result: { summary: "Earlier work", tokensBefore },
});

/** `entries` behind a proxy that counts reads of numeric indexes. */
export function countingEntries(entries: Entry[]): { entries: Entry[]; reads: () => number } {
  let reads = 0;
  const proxy = new Proxy(entries, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  return { entries: proxy, reads: () => reads };
}

/** `runs` behind a proxy that counts value reads by key. */
export function countingRuns(runs: Record<string, ToolRunView>): {
  runs: Record<string, ToolRunView>;
  reads: () => number;
} {
  let reads = 0;
  const proxy = new Proxy(runs, {
    get(target, key, receiver) {
      if (typeof key === "string") reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  return { runs: proxy, reads: () => reads };
}

/**
 * The ids of the rows in `prev` whose object is not the same in `next` at the
 * same index (appending keeps the index of every earlier row).
 */
export function changedRows(prev: ChatItem[], next: ChatItem[]): string[] {
  return prev.filter((item, i) => next[i] !== item).map((item) => item.id);
}

/** The id of every assistant row that shows the tool call `id`. */
export function rowsWithCall(items: ChatItem[], id: string): string[] {
  return items
    .filter(
      (item) =>
        (item.kind === "assistant" &&
          item.blocks.some((block) => block.kind === "tool" && block.id === id)) ||
        (item.kind === "tool" && item.tool.id === id),
    )
    .map((item) => item.id);
}
