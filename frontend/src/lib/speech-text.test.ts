import { describe, expect, it } from "vitest";

import { speechChunks, speechText } from "./speech-text";

describe("speechText", () => {
  it("keeps prose and drops Markdown marks", () => {
    expect(
      speechText(
        "# Plan\n\n> Note: **two** steps, _both_ ~~hard~~ easy.\n\n- [x] First\n2. Second `npm test`",
      ),
    ).toBe("Plan\nNote: two steps, both hard easy.\nFirst\nSecond npm test");
  });

  it("leaves out fenced code, whatever the fence, and keeps what follows", () => {
    expect(
      speechText("Run this:\n\n```sh\nrm -rf x\n```\n\nThen:\n\n~~~~\na\n~~~\nb\n~~~~\nDone."),
    ).toBe("Run this:\nThen:\nDone.");
  });

  it("is empty for a reply that is only code", () => {
    expect(speechText("```ts\nconst a = 1;\n```\n")).toBe("");
    expect(speechText("  \n")).toBe("");
  });

  it("reads link text, not addresses, and no images or HTML tags", () => {
    expect(
      speechText(
        "See [the guide](https://example.com/a?b=1) and [ref][1]. ![chart](a.png) <https://example.com> <b>Bold</b><br/> text <!-- hidden -->",
      ),
    ).toBe("See the guide and ref. Bold text");
  });

  it("reads table cells and skips the rule row and thematic breaks", () => {
    expect(speechText("| Name | Size |\n| --- | :-: |\n| a.ts | 2 kB |\n\n---\n\nEnd")).toBe(
      "Name, Size\na.ts, 2 kB\nEnd",
    );
  });

  it("keeps underscores and asterisks that are not emphasis", () => {
    expect(speechText("snake_case_name and 2 * 3 * 4")).toBe("snake_case_name and 2 * 3 * 4");
  });
});

describe("speechChunks", () => {
  it("returns short text whole and nothing for empty text", () => {
    expect(speechChunks("Hello there.")).toEqual(["Hello there."]);
    expect(speechChunks("   ")).toEqual([]);
  });

  it("cuts at the last sentence end within the limit", () => {
    expect(speechChunks("One two. Three four! Five six? Seven.", 22)).toEqual([
      "One two. Three four!",
      "Five six? Seven.",
    ]);
  });

  it("cuts Chinese at its own sentence ends", () => {
    expect(speechChunks("第一句话。第二句话！第三句话？第四句。", 11)).toEqual([
      "第一句话。第二句话！",
      "第三句话？第四句。",
    ]);
  });

  it("does not take a decimal point or a file name for a sentence end", () => {
    expect(speechChunks("Version 3.14 of a.ts is here. Next part follows now.", 34)).toEqual([
      "Version 3.14 of a.ts is here.",
      "Next part follows now.",
    ]);
  });

  it("cuts a long sentence at a comma or a space, then at the limit", () => {
    expect(speechChunks("alpha beta gamma delta", 12)).toEqual(["alpha beta", "gamma delta"]);
    expect(speechChunks("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
  });

  it("keeps a surrogate pair whole and every part within the limit", () => {
    const parts = speechChunks("ab😀😀😀😀", 5);
    expect(parts.join("")).toBe("ab😀😀😀😀");
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(5);
      expect(part).not.toMatch(/[\ud800-\udbff]$/);
    }
  });
});
