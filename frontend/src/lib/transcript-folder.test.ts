import { describe, expect, it } from "vitest";

import { reduceEvent, updateLive, type ChatSession } from "../store/session-reducer";
import type { PiEvent } from "./pi-types";
import {
  approvalAppended,
  assistantEnd,
  callId,
  changedRows,
  chatSession,
  compactionEnd,
  countingEntries,
  countingRuns,
  longHistory,
  noteAppended,
  rowsWithCall,
  toolEnd,
  toolResultEnd,
  toolStart,
  toolUpdate,
  userEnd,
} from "./test-transcript";
import {
  applyMarks,
  buildTranscript,
  createTranscriptFolder,
  foldEntries,
  liveItem,
  rowMarks,
  type ChatItem,
  type FoldedEntries,
  type ToolRunView,
  type TranscriptFolder,
} from "./transcript";

const NEW_CALL = "call-new";

type Step = (s: ChatSession) => ChatSession;
const ev =
  (event: PiEvent): Step =>
  (s) =>
    reduceEvent(s, event);
const delta =
  (kind: "text" | "thinking", text: string): Step =>
  (s) => ({ ...s, live: updateLive(s, kind, kind === "thinking" ? 0 : 1, text) });

const toolUse = ev(assistantEnd([NEW_CALL], 1));

type Case = {
  name: string;
  setup: Step[];
  step: Step;
  /** Entries the step appends. */
  appended: number;
  /** The settled rows the step may replace, from the rows after it. */
  allowed: (items: ChatItem[]) => string[];
};

const none = () => [];
const callRow = (items: ChatItem[]) => rowsWithCall(items, NEW_CALL);

const cases: Case[] = [
  { name: "text delta", setup: [], step: delta("text", "Hel"), appended: 0, allowed: none },
  { name: "thinking delta", setup: [], step: delta("thinking", "Hm"), appended: 0, allowed: none },
  { name: "user message_end", setup: [], step: ev(userEnd("More", 1)), appended: 1, allowed: none },
  { name: "assistant message_end", setup: [], step: toolUse, appended: 1, allowed: none },
  {
    name: "tool_execution_start",
    setup: [toolUse],
    step: ev(toolStart(NEW_CALL)),
    appended: 0,
    allowed: callRow,
  },
  {
    name: "tool_execution_update",
    setup: [toolUse, ev(toolStart(NEW_CALL))],
    step: ev(toolUpdate(NEW_CALL, "partial")),
    appended: 0,
    allowed: callRow,
  },
  {
    name: "tool_execution_end",
    setup: [toolUse, ev(toolStart(NEW_CALL)), ev(toolUpdate(NEW_CALL, "partial"))],
    step: ev(toolEnd(NEW_CALL, "done")),
    appended: 0,
    allowed: callRow,
  },
  {
    name: "toolResult message_end",
    setup: [toolUse, ev(toolStart(NEW_CALL)), ev(toolEnd(NEW_CALL, "done"))],
    step: ev(toolResultEnd(NEW_CALL, 2)),
    appended: 1,
    allowed: callRow,
  },
  {
    name: "approval entry_appended",
    setup: [toolUse],
    step: ev(approvalAppended("ap-new", NEW_CALL)),
    appended: 1,
    allowed: callRow,
  },
  {
    name: "custom_message entry_appended",
    setup: [],
    step: ev(noteAppended("note-new", "A note")),
    appended: 1,
    allowed: none,
  },
  {
    name: "compaction_end",
    setup: [],
    step: ev(compactionEnd(90_000)),
    appended: 1,
    allowed: none,
  },
];

/** The App's composition: folded settled rows plus the live tail. */
function compose(folded: FoldedEntries, s: ChatSession): ChatItem[] {
  const tail = liveItem(s.live, folded.results, s.runs, folded.approvals);
  const rows = applyMarks(folded.items, rowMarks(s.entries));
  return tail ? [...rows, tail] : rows;
}

describe("createTranscriptFolder on a 2,000-entry history", () => {
  const history = longHistory(500);

  it("folds the history like foldEntries", () => {
    const folded = createTranscriptFolder().fold(history, {});
    expect(history).toHaveLength(2000);
    expect(folded.items).toHaveLength(1500);
    expect(folded).toEqual(foldEntries(history, {}));
  });

  it.each(cases)("$name visits only new entries and keeps unaffected rows", (c) => {
    const folder = createTranscriptFolder();
    let s = chatSession({ entries: history });
    let folded = folder.fold(s.entries, s.runs);
    for (const step of c.setup) {
      s = step(s);
      folded = folder.fold(s.entries, s.runs);
    }
    const before = folded.items;
    const next = c.step(s);
    // Count reads of the inputs the step replaced; an unchanged input keeps its identity.
    const entries =
      next.entries === s.entries
        ? { entries: next.entries, reads: () => 0 }
        : countingEntries(next.entries);
    const runs =
      next.runs === s.runs ? { runs: next.runs, reads: () => 0 } : countingRuns(next.runs);
    const after = folder.fold(entries.entries, runs.runs);

    expect(entries.reads()).toBeLessThanOrEqual(2 + c.appended);
    expect(runs.reads()).toBeLessThanOrEqual(2 * Object.keys(next.runs).length);
    expect(changedRows(before, after.items).sort()).toEqual(c.allowed(after.items).sort());
    expect(after).toEqual(foldEntries(next.entries, next.runs));
    expect(compose(after, next)).toEqual(buildTranscript(next.entries, next.live, next.runs));
  });

  it("returns the same result for the same inputs", () => {
    const folder = createTranscriptFolder();
    const s = reduceEvent(chatSession({ entries: history }), userEnd("Hi", 1));
    const folded = folder.fold(s.entries, s.runs);
    // A StrictMode render calls the memo twice with the same inputs.
    expect(folder.fold(s.entries, s.runs)).toBe(folded);
  });

  it("returns a new result for new inputs even when no row changes", () => {
    const folder = createTranscriptFolder();
    const s = chatSession({ entries: history });
    const folded = folder.fold(s.entries, s.runs);
    // An approval for a call that is not in the history adds no row.
    const next = reduceEvent(s, approvalAppended("ap-unknown", "call-unknown"));
    const after = folder.fold(next.entries, next.runs);
    expect(after).not.toBe(folded);
    expect(after.items).toBe(folded.items);
    expect(after.approvals.get("call-unknown")).toBeDefined();
  });

  it("folds every row of a new branch, then only the changed row again", () => {
    const folder = createTranscriptFolder();
    const before = folder.fold(history, {}).items;
    // A fresh read of the branch: the same ids and content in new objects.
    const branch = structuredClone(history.slice(0, 1500));
    const entries = countingEntries(branch);
    const switched = folder.fold(entries.entries, {});
    expect(entries.reads()).toBeGreaterThanOrEqual(branch.length);
    expect(switched).toEqual(foldEntries(branch, {}));
    const old = new Set<ChatItem>(before);
    expect(switched.items.filter((item) => old.has(item))).toEqual([]);

    let s = chatSession({ entries: entries.entries });
    s = reduceEvent(s, toolUpdate(callId(10), "again"));
    const reads = entries.reads();
    const after = folder.fold(s.entries, s.runs);
    expect(entries.reads() - reads).toBeLessThanOrEqual(2);
    expect(changedRows(switched.items, after.items)).toEqual(["a10"]);
    expect(after).toEqual(foldEntries(s.entries, s.runs));
  });

  it("drops a removed run from the row that shows the call", () => {
    const folder = createTranscriptFolder();
    const entries = history.slice(0, 8);
    const run: ToolRunView = { id: callId(1), name: "bash", args: {}, text: "x", running: true };
    folder.fold(entries, { [callId(1)]: run });
    const after = folder.fold(entries, {});
    expect(after).toEqual(foldEntries(entries, {}));
    const row = after.items.find((item) => item.id === "a1");
    if (row?.kind !== "assistant") throw new Error("missing a1");
    expect(row.blocks.find((block) => block.kind === "tool")).toMatchObject({ run: undefined });
  });

  it("folds every row again after reset", () => {
    const folder = createTranscriptFolder();
    const before = folder.fold(history, {});
    folder.reset();
    const entries = countingEntries(history);
    const after = folder.fold(entries.entries, {});
    expect(entries.reads()).toBeGreaterThanOrEqual(history.length);
    expect(after.items.filter((item, i) => item === before.items[i])).toEqual([]);
    expect(after).toEqual(before);
  });
});

// A small seeded generator (mulberry32), so a failure replays.
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Move = { step: Step; reload?: boolean; call?: string; pairs?: string[] };

function randomMove(rand: () => number, s: ChatSession, time: number): Move {
  const pick = <T>(list: T[]) => list[Math.floor(rand() * list.length)]!;
  // Few call ids, so results, runs, and approvals collide and some results have no call.
  const call = `c${Math.floor(rand() * 8)}`;
  const roll = rand();
  if (roll < 0.12) return { step: ev(userEnd(`user ${time}`, time)) };
  if (roll < 0.26) {
    const calls =
      rand() < 0.3 ? [] : [call, ...(rand() < 0.3 ? [`c${Math.floor(rand() * 8)}`] : [])];
    return { step: ev(assistantEnd([...new Set(calls)], time, `text ${time}`)), pairs: calls };
  }
  if (roll < 0.4) return { step: ev(toolResultEnd(call, time, `out ${time}`)), call };
  if (roll < 0.47) return { step: ev(toolStart(call)), call };
  if (roll < 0.56) return { step: ev(toolUpdate(call, `part ${time}`)), call };
  if (roll < 0.62) return { step: ev(toolEnd(call, `end ${time}`)), call };
  if (roll < 0.69) return { step: ev(approvalAppended(`ap-${time}`, call)), call };
  if (roll < 0.73) return { step: ev(compactionEnd(1000 * time)) };
  if (roll < 0.78)
    return { step: ev(noteAppended(`note-${time}`, rand() < 0.2 ? "" : `n ${time}`)) };
  if (roll < 0.8) {
    return {
      step: ev({
        type: "entry_appended",
        entry: {
          id: `bg-${time}`,
          type: "custom_message",
          customType: "background-task-notification",
          message: "<task-name>job</task-name><status>completed</status>",
        },
      }),
    };
  }
  if (roll < 0.86) return { step: delta(pick(["text", "thinking"] as const), `d${time}`) };
  const ids = Object.keys(s.runs);
  if (roll < 0.9 && ids.length > 0) {
    // A removed run is a full fold, so every row may change.
    const gone = pick(ids);
    return {
      step: (cur) => ({
        ...cur,
        runs: Object.fromEntries(Object.entries(cur.runs).filter(([id]) => id !== gone)),
      }),
      reload: true,
    };
  }
  // A fresh read: a random prefix in new objects, as after branch navigation or load more.
  const keep = Math.floor(rand() * (s.entries.length + 1));
  return {
    step: (cur) => ({ ...cur, entries: structuredClone(cur.entries.slice(0, keep)) }),
    reload: true,
  };
}

describe("createTranscriptFolder on random event sequences", () => {
  it("always equals the full fold and keeps the rows the event does not affect", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rand = random(seed);
      const folder: TranscriptFolder = createTranscriptFolder();
      let s = chatSession();
      let folded = folder.fold(s.entries, s.runs);
      for (let time = 1; time <= 60; time++) {
        const move = randomMove(rand, s, time);
        const next = move.step(s);
        const after = folder.fold(next.entries, next.runs);
        const label = `seed ${seed}, step ${time}`;
        expect(compose(after, next), label).toEqual(
          buildTranscript(next.entries, next.live, next.runs),
        );
        // An assistant call that pairs an earlier standalone result is a full fold.
        const repairs = (move.pairs ?? []).some((id) =>
          folded.items.some((item) => item.kind === "tool" && item.tool.id === id),
        );
        if (!move.reload && !repairs) {
          const allowed = new Set(move.call ? rowsWithCall(folded.items, move.call) : []);
          const replaced = changedRows(folded.items, after.items);
          expect(
            replaced.filter((id) => !allowed.has(id)),
            label,
          ).toEqual([]);
        }
        s = next;
        folded = after;
      }
    }
  });
});

// History loads tail-first in pages (ADR-031). A page starts at the call of
// its results, so prepending one never changes a row already shown.
describe("a prepended page", () => {
  it("folds like the whole array and keeps every shown row", () => {
    const all = longHistory(40);
    // Pages start at a user message, as the Go reader's boundary allows.
    const cut = all.findIndex((e) => e.id === "u25");
    const folder = createTranscriptFolder();
    const shown = folder.fold(all.slice(cut), {}).items;

    const prepended = folder.fold([...all.slice(0, cut), ...all.slice(cut)], {}).items;

    expect(prepended).toEqual(foldEntries(all).items);
    const byId = new Map(prepended.map((row) => [row.id, row]));
    for (const row of shown) expect(byId.get(row.id)).toEqual(row);
  });
});
