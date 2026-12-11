import { describe, expect, it } from "vitest";

import { SESSION_CHUNK_COST, SESSION_WIDE_COST, speechChunks, speechText } from "./speech-text";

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
        "See [the guide](https://example.com/a?b=1) and [ref][1]. ![chart](a.png) <https://example.com> <b>Bold</b><br/> text <!-- hidden -->\n\n[1]: https://example.com/ref",
      ),
    ).toBe("See the guide and ref. Bold text");
  });

  it("reads table cells and skips the rule row and thematic breaks", () => {
    expect(speechText("| Name | Size |\n| --- | :-: |\n| a.ts | 2 kB |\n\n---\n\nEnd")).toBe(
      "Name, Size\na.ts, 2 kB\nEnd",
    );
  });

  it("leaves out indented code, and code inside a quote or a list", () => {
    expect(speechText("    const value = 123;\n    console.log(value);")).toBe("");
    expect(speechText("> ```js\n> const value = 123;\n> ```")).toBe("");
    expect(speechText("- Step:\n\n  ```sh\n  rm -rf x\n  ```\n- Done")).toBe("Step:\nDone");
    expect(speechText("Before\n\n    indented()\n\nAfter")).toBe("Before\nAfter");
  });

  it("leaves out a comment or an HTML block that spans lines", () => {
    expect(speechText("Visible\n\n<!-- hidden note\nprivate not shown\n-->\n\nDone")).toBe(
      "Visible\nDone",
    );
    expect(speechText("Visible\n<!-- hidden note\nprivate not shown\n-->\nDone")).not.toContain(
      "private",
    );
    expect(speechText("<details>\n<summary>More</summary>\nsecret\n</details>\n\nShown")).toBe(
      "Shown",
    );
  });

  it("reads no link definition, and a destination with parentheses whole", () => {
    expect(
      speechText(
        "See [example](https://example.com/a_(b)) and [ref][id].\n\n[id]: https://example.com/path",
      ),
    ).toBe("See example and ref.");
  });

  it("does not read a bare address", () => {
    expect(speechText("Docs: https://example.com/docs and <https://example.org>.")).toBe(
      "Docs: and .",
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

  it("counts a wide character as several when given a cost", () => {
    const cost = (part: string) =>
      Array.from(part).reduce((sum, ch) => sum + (/[\u4e00-\u9fff。，]/.test(ch) ? 3 : 1), 0);
    // Wide text: a third as many characters fit.
    expect(speechChunks("一二三。四五六。七八九。", 24, 3)).toEqual([
      "一二三。四五六。",
      "七八九。",
    ]);
    // Other text is unchanged by the cost of a wide character.
    expect(speechChunks("One two. Three four! Five six? Seven.", 22, 3)).toEqual(
      speechChunks("One two. Three four! Five six? Seven.", 22),
    );
    // Mixed, with no place to cut: still within the cost.
    const parts = speechChunks("中文English混排没有标点".repeat(20), 30, 3);
    expect(parts.join("")).toBe("中文English混排没有标点".repeat(20));
    for (const part of parts) expect(cost(part)).toBeLessThanOrEqual(30);
  });

  it("sizes a session turn at 80 wide characters or 240 others", () => {
    const turn = (text: string) => speechChunks(text, SESSION_CHUNK_COST, SESSION_WIDE_COST);
    expect(turn("字".repeat(200)).map((part) => part.length)).toEqual([80, 80, 40]);
    expect(turn("a".repeat(500)).map((part) => part.length)).toEqual([240, 240, 20]);
  });
});
