import { describe, expect, it } from "vitest";

import type { ChatItem } from "./transcript";
import { answerMarkdown, runMessages } from "./transcript-search";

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

describe("runMessages", () => {
  const at = (ms: number) => new Date(ms).toISOString();

  it("lists the assistant messages after the last message from the user, preambles included", () => {
    const items = [
      reply("a0", [text("Earlier.")], { timestamp: at(100) }),
      user,
      reply("a1", [thinking, text("Let me look."), tool], { timestamp: at(200) }),
      reply("live-300", [text("Fixed"), text("it")], { live: true }),
    ];
    expect(runMessages(items, 300)).toEqual({
      messages: [
        { id: "a1", stamp: 200, markdown: "Let me look.", live: false },
        { id: "live-300", stamp: 300, markdown: "Fixed\n\nit", live: true },
      ],
      stopped: false,
    });
  });

  it("is empty without a reply since the user's message", () => {
    expect(
      runMessages([reply("a0", [text("Earlier.")], { timestamp: at(100) }), user]).messages,
    ).toEqual([]);
    expect(runMessages([]).messages).toEqual([]);
  });

  it("says when the last message was stopped or failed", () => {
    const half = (more: Partial<Assistant>) =>
      runMessages([user, reply("a", [text("Half")], { timestamp: at(200), ...more })]).stopped;
    expect(half({ stopReason: "aborted" })).toBe(true);
    expect(half({ stopReason: "error" })).toBe(true);
    expect(half({ error: "boom" })).toBe(true);
    expect(half({})).toBe(false);
  });

  it("leaves out a message whose time is not known", () => {
    expect(runMessages([user, reply("a", [text("One.")])]).messages).toEqual([]);
    expect(runMessages([user, reply("live-1", [text("One.")], { live: true })]).messages).toEqual(
      [],
    );
  });
});
