import { afterEach, describe, expect, it } from "vitest";

import type { ChatItem, ToolBlock } from "./transcript";
import { findInTranscript, findRanges, foldCase, searchableText } from "./transcript-search";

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

  it("returns no ranges for a match only in Markdown syntax", () => {
    const row = document.createElement("div");
    row.innerHTML = "<div data-find-text><p>The <strong>needle</strong></p></div>";
    expect(findRanges(row, "**needle**")).toEqual([]);
  });
});
