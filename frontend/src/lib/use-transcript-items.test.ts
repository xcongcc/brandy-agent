import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Entry } from "../mygo";
import { reduceEvent, type ChatSession } from "../store/session-reducer";
import {
  approvalAppended,
  callId,
  chatSession,
  compactionEnd,
  countingEntries,
  longHistory,
  noteAppended,
  toolResultEnd,
  userEnd,
} from "./test-transcript";
import { buildTranscript, type ChatItem } from "./transcript";
import { useTranscriptItems } from "./use-transcript-items";

let root: Root | null = null;
let items: ChatItem[] = [];

function Probe({ session }: { session: ChatSession | null }) {
  items = useTranscriptItems(session?.entries, session?.runs, session?.live ?? null);
  return null;
}

async function render(session: ChatSession | null) {
  if (!root) {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  // StrictMode calls each memo twice, as the App does in development.
  await act(async () =>
    root!.render(createElement(StrictMode, null, createElement(Probe, { session }))),
  );
  return items;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  items = [];
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("useTranscriptItems", () => {
  const history = longHistory(500);

  it("shows each new entry when neither live nor runs change", async () => {
    let s = chatSession({ entries: history });
    expect(await render(s)).toEqual(buildTranscript(s.entries, s.live, s.runs));
    for (const event of [
      userEnd("Next question", 1),
      toolResultEnd(callId(3), 2, "again"),
      approvalAppended("ap-1", callId(3)),
      noteAppended("note-1", "A note"),
      compactionEnd(50_000),
    ]) {
      const next = reduceEvent(s, event);
      expect(next.live).toBe(s.live);
      expect(next.runs).toBe(s.runs);
      s = next;
      expect(await render(s)).toEqual(buildTranscript(s.entries, s.live, s.runs));
    }
  });

  it("folds every row again when the same entries return after no session", async () => {
    const counted = countingEntries(history as Entry[]);
    const s = chatSession({ entries: counted.entries });
    const first = await render(s);
    expect(await render(null)).toEqual([]);
    const reads = counted.reads();
    const again = await render(s);
    expect(counted.reads() - reads).toBeGreaterThanOrEqual(history.length);
    expect(again.filter((item, i) => item === first[i])).toEqual([]);
    expect(again).toEqual(first);
  });
});
