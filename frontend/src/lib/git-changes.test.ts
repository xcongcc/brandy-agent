import { afterEach, describe, expect, it } from "vitest";

import { canStage, hunkLabel, hunkLines, hunkRange, stageState, wholeReason } from "./git-changes";
import { setLocale } from "./i18n";

afterEach(() => setLocale("en"));

describe("hunkLines", () => {
  it("classifies by the first character only", () => {
    expect(hunkLines([" ctx", "+add", "-del", "+++ not a header", "--- nor this", ""])).toEqual([
      { kind: "ctx", text: "ctx" },
      { kind: "add", text: "add" },
      { kind: "del", text: "del" },
      { kind: "add", text: "++ not a header" },
      { kind: "del", text: "-- nor this" },
      { kind: "ctx", text: "" },
    ]);
  });

  it("keeps a carriage return and reads the no-newline note", () => {
    expect(hunkLines(["+crlf\r", "\\ No newline at end of file"])).toEqual([
      { kind: "add", text: "crlf\r" },
      { kind: "note", text: "No newline at end of file" },
    ]);
  });
});

describe("hunkRange", () => {
  it("reads counts, defaulting an omitted one to 1", () => {
    expect(hunkRange("@@ -1,3 +1,4 @@ function f()")).toEqual({
      oldStart: 1,
      oldCount: 3,
      newStart: 1,
      newCount: 4,
      context: "function f()",
    });
    expect(hunkRange("@@ -20 +21 @@")).toEqual({
      oldStart: 20,
      oldCount: 1,
      newStart: 21,
      newCount: 1,
      context: "",
    });
    expect(hunkRange("@@ -0,0 +1,2 @@")?.newCount).toBe(2);
  });

  it("rejects what is not a hunk header", () => {
    expect(hunkRange("diff --git a/x b/x")).toBeNull();
    expect(hunkRange("@@ -a +b @@")).toBeNull();
  });
});

describe("hunkLabel", () => {
  it("names the newer lines, or the older ones for a removal", () => {
    expect(hunkLabel("@@ -1,3 +1,4 @@")).toBe("Lines 1–4");
    expect(hunkLabel("@@ -20 +21 @@")).toBe("Line 21");
    expect(hunkLabel("@@ -5,3 +4,0 @@")).toBe("Lines 5–7");
    expect(hunkLabel("not a header")).toBe("not a header");
  });

  it("speaks Chinese", () => {
    setLocale("zh");
    expect(hunkLabel("@@ -1,3 +1,4 @@")).toBe("第 1–4 行");
  });
});

describe("stage state", () => {
  it("is staged, partial, or unstaged", () => {
    expect(stageState({ staged: true, unstaged: false })).toBe("staged");
    expect(stageState({ staged: true, unstaged: true })).toBe("partial");
    expect(stageState({ staged: false, unstaged: true })).toBe("unstaged");
  });

  it("refuses conflicts", () => {
    expect(canStage({ status: "U" })).toBe(false);
    expect(canStage({ status: "??" })).toBe(true);
  });
});

describe("wholeReason", () => {
  it("maps Go's reasons and shows an unknown one as is", () => {
    expect(wholeReason("binary")).toBe("Binary files are staged as a whole file.");
    expect(wholeReason("something new")).toBe("something new");
  });
});
