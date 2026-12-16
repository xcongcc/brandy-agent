import { describe, expect, it } from "vitest";
import { runtimePreview } from "./RuntimeDiagnosticsPreview";

describe("runtimePreview", () => {
  it("preserves all fixed classifications and the 128-entry bound", () => {
    const codes = [
      "oversized_record",
      "malformed_record",
      "malformed_response",
      "response_deadline",
      "unexpected_exit",
    ];
    const entries = Array.from({ length: 128 }, (_, i) => codes[i % codes.length]);
    expect(runtimePreview(entries)).toBe(entries.join("\n"));
    expect(runtimePreview([])).toBe("");
    expect(runtimePreview([...entries, codes[0]])).toBeNull();
  });
  it.each([
    null,
    undefined,
    {},
    "unexpected_exit",
    [42],
    ["synthetic/raw/path"],
    ["__proto__"],
    Array(1),
  ])("rejects invalid input %j", (input) => {
    expect(runtimePreview(input)).toBeNull();
  });
});
