import { describe, expect, it } from "vitest";

import {
  addFetched,
  declaredSummary,
  issueMessage,
  listedToRow,
  noteOf,
  withoutField,
} from "./fetched-params";

describe("fetched-params", () => {
  it("prefills only declared values", () => {
    expect(listedToRow({ id: "a" })).toEqual({ id: "a", name: "", reasoning: false });
    expect(
      listedToRow({ id: "a", name: "A", contextWindow: 10, maxTokens: 5, reasoning: true }),
    ).toEqual({ id: "a", name: "A", contextWindow: 10, maxTokens: 5, reasoning: true });
    expect(listedToRow({ id: "v", input: ["text", "image"] })).toEqual({
      id: "v",
      name: "",
      reasoning: false,
      input: ["text", "image"],
    });
    expect(listedToRow({ id: "t", input: ["text"] })).toEqual({
      id: "t",
      name: "",
      reasoning: false,
    });
  });

  it("summarizes declared image input", () => {
    expect(declaredSummary({ id: "v", input: ["text", "image"] })).toContain("images");
  });

  it("notes undeclared token fields unless an issue explains them", () => {
    expect(noteOf({ id: "a", contextWindow: 10, maxTokens: 5 })).toBeUndefined();
    const issue = { field: "maxTokens", source: "max_tokens", code: "not_number" };
    expect(noteOf({ id: "a", contextWindow: 10, issues: [issue] })).toEqual({
      issues: [issue],
      undeclared: [],
    });
    expect(noteOf({ id: "a", reasoning: true })).toEqual({
      issues: [],
      undeclared: ["contextWindow", "maxTokens"],
    });
  });

  it("drops what a note says about an edited field", () => {
    const note = {
      issues: [{ field: "reasoning", source: "reasoning", code: "not_boolean" }],
      undeclared: ["contextWindow" as const],
    };
    expect(withoutField(note, "maxTokens")).toBe(note);
    expect(withoutField(note, "contextWindow")).toEqual({ issues: note.issues, undeclared: [] });
    expect(withoutField(withoutField(note, "contextWindow")!, "reasoning")).toBeUndefined();
  });

  it("shows an unknown issue code as is", () => {
    expect(
      issueMessage({ field: "maxTokens", source: "max_tokens", code: "odd", value: "7" }),
    ).toBe("max_tokens (7): odd");
  });

  it("adds new models in list order up to the cap", () => {
    const existing = [{ id: " b ", name: "", reasoning: true }];
    const got = addFetched(existing, [{ id: "a" }, { id: "b", maxTokens: 9 }, { id: "c" }], 2);
    expect(got.models).toEqual([existing[0], { id: "a", name: "", reasoning: false }]);
    expect(got.added.map((m) => m.id)).toEqual(["a"]);
    expect(got.skipped).toBe(1);
  });
});
