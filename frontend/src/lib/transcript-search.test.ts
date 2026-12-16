import { afterEach, describe, expect, it, vi } from "vitest";

import { reduceEvent } from "../store/session-reducer";
import { setLocale } from "./i18n";
import { callId, chatSession, longHistory, toolUpdate } from "./test-transcript";
import { createTranscriptFolder, type ChatItem, type ToolBlock } from "./transcript";
import {
  findInTranscript,
  findRanges,
  foldCase,
  revealInScrollers,
  searchableText,
} from "./transcript-search";

const tool: ToolBlock = {
  kind: "tool",
  id: "call-1",
  name: "bash",
  args: { command: "grep needle" },
  result: { id: "call-1", name: "bash", text: "needle in output", images: [], isError: false },
};

const items: ChatItem[] = [
  { kind: "user", id: "u1", text: "Where is the Needle?", images: [] },
  {
    kind: "assistant",
    id: "a1",
    blocks: [
      { kind: "thinking", text: "needle in thinking" },
      { kind: "text", text: "needle in a folded preamble" },
      tool,
    ],
  },
  { kind: "tool", id: "t1", tool },
  {
    kind: "assistant",
    id: "a2",
    blocks: [{ kind: "text", text: "The **needle** is in `hay.ts`." }],
  },
  { kind: "branch", id: "b1", summary: "Earlier attempt with the needle" },
  { kind: "note", id: "n1", text: "Note: needle" },
  { kind: "compaction", id: "c1", summary: "needle in a compaction summary" },
  { kind: "user", id: "u2", text: "缓存失效的原因是什么", images: [] },
  { kind: "assistant", id: "a3", blocks: [], error: "Provider error: needle" },
];

afterEach(() => {
  document.body.innerHTML = "";
});

describe("findInTranscript", () => {
  it("finds visible message text case-insensitively", () => {
    expect(findInTranscript(items, "NEEDLE")).toEqual([0, 3, 4, 5, 8]);
  });

  it("skips thinking, folded preambles, tool calls, and compaction summaries", () => {
    expect(searchableText(items[1]!)).toBe("");
    expect(searchableText(items[2]!)).toBe("");
    expect(searchableText(items[6]!)).toBe("");
    expect(findInTranscript(items, "thinking")).toEqual([]);
    expect(findInTranscript(items, "output")).toEqual([]);
  });

  it("matches the Markdown source of an answer", () => {
    expect(findInTranscript(items, "**needle**")).toEqual([3]);
  });

  it("finds a CJK substring", () => {
    expect(findInTranscript(items, "失效")).toEqual([7]);
  });

  it("returns nothing for an empty or blank query", () => {
    expect(findInTranscript(items, "")).toEqual([]);
    expect(findInTranscript(items, "   ")).toEqual([]);
  });
});

describe("findInTranscript for an approved plan", () => {
  afterEach(() => setLocale("en"));

  it("matches the marker in the interface language", () => {
    const items: ChatItem[] = [{ kind: "plan-approved", id: "x1" }];
    expect(findInTranscript(items, "plan approved")).toEqual([0]);
    setLocale("zh");
    expect(findInTranscript(items, "计划已批准")).toEqual([0]);
    expect(findInTranscript(items, "plan approved")).toEqual([]);
  });

  it("matches the notes but not the folded edited plan", () => {
    const items: ChatItem[] = [
      { kind: "plan-approved", id: "x1", notes: "Keep the API", plan: "1. Rename the cache" },
    ];
    expect(findInTranscript(items, "keep the api")).toEqual([0]);
    expect(findInTranscript(items, "rename the cache")).toEqual([]);
  });
});

describe("foldCase", () => {
  it("keeps the length when a lowercase form is longer", () => {
    expect(foldCase("İstanbul ABC")).toHaveLength("İstanbul ABC".length);
    expect(foldCase("ABC")).toBe("abc");
  });
});

describe("findRanges", () => {
  it("returns ranges inside find scopes only, across formatting", () => {
    const row = document.createElement("div");
    row.innerHTML =
      "<div data-find-text><p>The <strong>nee</strong>dle and a NEEDLE</p></div><footer><button>needle</button></footer>";
    document.body.append(row);
    const before = row.innerHTML;
    const ranges = findRanges(row, "needle");
    expect(ranges.map((range) => range.toString())).toEqual(["needle", "NEEDLE"]);
    expect(ranges[0]!.startContainer.textContent).toBe("nee");
    expect(ranges[0]!.endContainer.textContent).toBe("dle and a NEEDLE");
    // The rendered message is only read.
    expect(row.innerHTML).toBe(before);
  });

  it("excludes code language headers regardless of hover styling", () => {
    const row = document.createElement("div");
    row.innerHTML =
      '<div data-find-text><div data-streamdown="code-block-header"><span>javascript</span></div><div data-streamdown="code-block-body"><code>// <span>java</span><span>script</span></code></div></div>';
    const ranges = findRanges(row, "javascript");
    expect(ranges.map((range) => range.toString())).toEqual(["javascript"]);
    expect(
      ranges[0]!.startContainer.parentElement?.closest('[data-streamdown="code-block-body"]'),
    ).not.toBeNull();
    expect(findRanges(row, "javascript//")).toEqual([]);
    row.querySelector("code")!.textContent = "// no language name";
    expect(findRanges(row, "javascript")).toEqual([]);
    expect(
      findInTranscript(
        [
          {
            kind: "assistant",
            id: "code",
            blocks: [{ kind: "text", text: "```javascript\n// no language name\n```" }],
          },
        ],
        "javascript",
      ),
    ).toEqual([0]);
  });

  it("returns no ranges for a match only in Markdown syntax", () => {
    const row = document.createElement("div");
    row.innerHTML = "<div data-find-text><p>The <strong>needle</strong></p></div>";
    expect(findRanges(row, "**needle**")).toEqual([]);
  });
});

describe("findInTranscript cache", () => {
  it("folds a settled row once and only the changed row again", () => {
    const settled: ChatItem = { kind: "user", id: "s1", text: "A Settled Needle", images: [] };
    const live = (text: string): ChatItem => ({
      kind: "assistant",
      id: "live",
      live: true,
      blocks: [{ kind: "text", text }],
    });
    expect(findInTranscript([settled, live("needle")], "needle")).toEqual([0, 1]);
    const lower = vi.spyOn(String.prototype, "toLowerCase");
    try {
      expect(findInTranscript([settled, live("needle and more")], "needle")).toEqual([0, 1]);
      // The query and the new live row; the settled row's text is not folded again.
      expect(lower.mock.contexts.map(String)).toEqual(["needle", "needle and more"]);
    } finally {
      lower.mockRestore();
    }
  });

  it("folds only the row a tool update rebuilds", () => {
    const folder = createTranscriptFolder();
    let s = chatSession({ entries: longHistory(20) });
    findInTranscript(folder.fold(s.entries, s.runs).items, "output");
    s = reduceEvent(s, toolUpdate(callId(7), "streamed output"));
    const items = folder.fold(s.entries, s.runs).items;
    const lower = vi.spyOn(String.prototype, "toLowerCase");
    try {
      expect(findInTranscript(items, "answer 7")).toEqual([items.findIndex((i) => i.id === "f7")]);
      // The query and the one rebuilt row (its preamble is folded, so its text
      // is empty); the other 59 rows hit the cache.
      const rebuilt = searchableText(items.find((item) => item.id === "a7")!);
      expect(lower.mock.contexts.map(String)).toEqual(["answer 7", rebuilt]);
    } finally {
      lower.mockRestore();
    }
  });
});

describe("revealInScrollers", () => {
  it("scrolls an inner scroll box so the range is inside it", () => {
    const row = document.createElement("div");
    row.innerHTML =
      '<div data-find-text><div class="overflow-y-auto" style="overflow: auto"><pre>line\nzebra</pre></div></div>';
    document.body.append(row);
    const box = row.querySelector<HTMLElement>(".overflow-y-auto")!;
    // The box shows 0–100 (vertically) and 0–200 (horizontally); the match sits at 400 and 500.
    Object.defineProperties(box, {
      clientHeight: { value: 100 },
      scrollHeight: { value: 1000 },
      clientWidth: { value: 200 },
      scrollWidth: { value: 900 },
    });
    box.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100);
    const range = findRanges(row, "zebra")[0]!;
    range.getBoundingClientRect = () =>
      new DOMRect(500 - box.scrollLeft, 400 - box.scrollTop, 40, 20);
    revealInScrollers(range, row);
    expect(box.scrollTop).toBe(360);
    expect(box.scrollLeft).toBe(420);
    const shown = range.getBoundingClientRect();
    expect(shown.top).toBeGreaterThanOrEqual(0);
    expect(shown.bottom).toBeLessThanOrEqual(100);
    expect(shown.right).toBeLessThanOrEqual(200);
  });
});
