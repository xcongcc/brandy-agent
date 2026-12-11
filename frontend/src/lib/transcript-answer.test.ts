import { describe, expect, it } from "vitest";

import type { ChatItem } from "./transcript";
import { answerMarkdown, lastAnswer } from "./transcript-search";

type Assistant = Extract<ChatItem, { kind: "assistant" }>;

const user: ChatItem = { kind: "user", id: "u1", text: "Hi", images: [] };
const text = (value: string) => ({ kind: "text", text: value }) as Assistant["blocks"][number];
const tool = { kind: "tool" } as Assistant["blocks"][number];
const thinking = { kind: "thinking", text: "hm" } as Assistant["blocks"][number];
const reply = (
  id: string,
  blocks: Assistant["blocks"],
  more: Partial<Assistant> = {},
): Assistant => ({
  kind: "assistant",
  id,
  blocks,
  ...more,
});

describe("answerMarkdown", () => {
  it("joins the text of a finished answer", () => {
    expect(answerMarkdown(reply("a", [text("One."), text("Two.")]))).toBe("One.\n\nTwo.");
  });

  it("is empty for a message still changing and for a preamble to tool steps", () => {
    expect(answerMarkdown(reply("a", [text("One.")], { live: true }))).toBe("");
    expect(answerMarkdown(reply("a", [thinking, text("Let me look."), tool]))).toBe("");
  });
});

describe("lastAnswer", () => {
  it("is the last reply after the last message from the user", () => {
    const items = [
      user,
      reply("a1", [thinking, text("Let me look."), tool]),
      reply("a2", [text("Done.")]),
    ];
    expect(lastAnswer(items)).toEqual({ id: "a2", markdown: "Done." });
  });

  it("is null without a reply since the user's message", () => {
    expect(lastAnswer([reply("a0", [text("Earlier.")]), user])).toBeNull();
    expect(lastAnswer([])).toBeNull();
  });

  it("is null for a run that was stopped, failed, or ended in tool steps or no text", () => {
    expect(lastAnswer([user, reply("a", [text("Half")], { stopReason: "aborted" })])).toBeNull();
    expect(lastAnswer([user, reply("a", [text("Half")], { stopReason: "error" })])).toBeNull();
    expect(lastAnswer([user, reply("a", [text("Half")], { error: "boom" })])).toBeNull();
    expect(lastAnswer([user, reply("a", [thinking, text("Let me look."), tool])])).toBeNull();
    expect(lastAnswer([user, reply("a", [text("  ")])])).toBeNull();
    expect(lastAnswer([user, reply("a", [text("One.")], { live: true })])).toBeNull();
  });

  it("looks past rows that are not messages", () => {
    const note: ChatItem = { kind: "notification", id: "n1" };
    expect(lastAnswer([user, reply("a", [text("Done.")]), note])).toEqual({
      id: "a",
      markdown: "Done.",
    });
  });
});
