import { describe, expect, it } from "vitest";

import { replyJumpTarget, replyStarts } from "./reply-jump";
import type { ChatItem } from "./transcript";

const user = (id: string): ChatItem => ({ kind: "user", id, text: id, images: [] });
const assistant = (id: string): ChatItem => ({ kind: "assistant", id, blocks: [] });
const tool = (id: string): ChatItem =>
  ({ kind: "tool", id, tool: { id, name: "bash", args: {} } }) as unknown as ChatItem;
const compaction = (id: string): ChatItem => ({ kind: "compaction", id, summary: "" });
const note = (id: string): ChatItem => ({ kind: "note", id, text: id });
const planApproved = (id: string): ChatItem => ({ kind: "plan-approved", id });

describe("replyStarts", () => {
  it("stops at the first row of each reply, not at user messages", () => {
    const items = [
      user("u1"),
      assistant("a1"),
      tool("t1"),
      assistant("a2"),
      user("u2"),
      assistant("a3"),
    ];
    expect(replyStarts(items)).toEqual([1, 5]);
  });

  it("starts a reply at a tool row when pi called a tool before any text", () => {
    expect(replyStarts([user("u1"), tool("t1"), assistant("a1")])).toEqual([1]);
  });

  it("keeps a reply whole across a compaction or a note", () => {
    const items = [user("u1"), assistant("a1"), compaction("c"), note("n"), assistant("a2")];
    expect(replyStarts(items)).toEqual([1]);
  });

  it("starts a new reply after a steering message and after an approved plan", () => {
    const items = [
      user("u1"),
      assistant("a1"),
      user("steer"),
      tool("t1"),
      planApproved("p"),
      assistant("a2"),
    ];
    expect(replyStarts(items)).toEqual([1, 3, 5]);
  });

  it("counts a reply at the top of a page that starts mid-turn", () => {
    expect(replyStarts([tool("t0"), assistant("a0"), user("u1"), assistant("a1")])).toEqual([0, 3]);
  });

  it("has no stops without replies", () => {
    expect(replyStarts([])).toEqual([]);
    expect(replyStarts([user("u1"), note("n")])).toEqual([]);
  });
});

describe("replyJumpTarget", () => {
  // Replies at rows 1, 4, and 7, each 400 px below the previous one; the
  // scroller reaches 2,000 px.
  const starts = [
    { index: 1, start: 100 },
    { index: 4, start: 500 },
    { index: 7, start: 900 },
  ];
  const maxTop = 2000;

  it("goes to the start of the reply the view is inside, then to the one before", () => {
    expect(replyJumpTarget(starts, 700, maxTop, -1)).toEqual({ kind: "row", index: 4, ordinal: 2 });
    expect(replyJumpTarget(starts, 500, maxTop, -1)).toEqual({ kind: "row", index: 1, ordinal: 1 });
  });

  it("goes to the next reply below the top of the view", () => {
    expect(replyJumpTarget(starts, 100, maxTop, 1)).toEqual({ kind: "row", index: 4, ordinal: 2 });
    expect(replyJumpTarget(starts, 0, maxTop, 1)).toEqual({ kind: "row", index: 1, ordinal: 1 });
  });

  it("treats a subpixel offset as the reply it landed on", () => {
    expect(replyJumpTarget(starts, 501.5, maxTop, -1)).toEqual({
      kind: "row",
      index: 1,
      ordinal: 1,
    });
    expect(replyJumpTarget(starts, 498.5, maxTop, 1)).toEqual({
      kind: "row",
      index: 7,
      ordinal: 3,
    });
  });

  it("does nothing before the first reply", () => {
    expect(replyJumpTarget(starts, 100, maxTop, -1)).toEqual({ kind: "none" });
    expect(replyJumpTarget([], 300, maxTop, -1)).toEqual({ kind: "none" });
  });

  it("returns to the latest output past the last reply, then does nothing", () => {
    expect(replyJumpTarget(starts, 900, maxTop, 1)).toEqual({ kind: "latest" });
    expect(replyJumpTarget([], 300, maxTop, 1)).toEqual({ kind: "latest" });
    expect(replyJumpTarget(starts, maxTop, maxTop, 1)).toEqual({ kind: "none" });
  });

  it("follows the latest output for a reply that cannot reach the top of the view", () => {
    // The last reply starts within the last screen: the scroller stops at 800.
    expect(replyJumpTarget(starts, 500, 800, 1)).toEqual({ kind: "latest", index: 7, ordinal: 3 });
  });
});
