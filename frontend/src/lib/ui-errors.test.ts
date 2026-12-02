import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { supportReport } from "./support-report";
import {
  clearUiErrors,
  componentNames,
  recordUiError,
  redactLocations,
  redactMessage,
  uiErrors,
} from "./ui-errors";

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  clearUiErrors();
});

afterEach(() => consoleError.mockRestore());

const FORBIDDEN = ["/Users/", "/home/", "C:\\", "~/", "://"];

describe("redaction", () => {
  it("removes quoted text and JSON snippets", () => {
    expect(redactMessage(`Cannot read properties of undefined (reading 'apiKey')`)).toBe(
      "Cannot read properties of undefined (reading …)",
    );
    expect(redactMessage('bad value "sk-123" in `x`')).toBe("bad value … in …");
    expect(redactMessage("Unexpected token 'o', \"{token: 1}\" is not valid JSON")).toBe(
      "Unexpected token …, … is not valid JSON",
    );
    expect(redactMessage("JSON.parse: unexpected character at line 1 column 2 {secret}")).toBe(
      "JSON.parse: …",
    );
  });

  it("removes paths and URLs in messages", () => {
    const cases: [string, string][] = [
      ["failed at /Users/ana/project/a.ts", "failed at …"],
      ["failed at /home/ana/a.ts:3", "failed at …"],
      ["open C:\\Users\\ana\\a.json failed", "open … failed"],
      ["share \\\\server\\share\\a.txt gone", "share … gone"],
      ["see ~/notes/a.md", "see …"],
      ["fetch http://localhost:5173/src/App.tsx?t=1 failed", "fetch … failed"],
      ["load file:///tmp/a.js failed", "load … failed"],
      ["(path=/etc/passwd)", "(path=…)"],
    ];
    for (const [input, output] of cases) expect(redactMessage(input)).toBe(output);
  });

  it("leaves relative paths and slashes between words", () => {
    expect(redactLocations("a/b and x / y")).toBe("a/b and x / y");
    expect(redactMessage("ratio 3/4 of a/b")).toBe("ratio 3/4 of a/b");
  });

  it("caps the message at 160 characters", () => {
    const message = redactMessage("x".repeat(400));
    expect(message).toHaveLength(160);
    expect(message.endsWith("…")).toBe(true);
  });

  it("keeps component names only", () => {
    const stack = [
      "",
      "    at ToolCard (http://localhost:5173/src/components/ToolCard.tsx:12:3)",
      "    at ErrorBoundary (/Users/ana/brandy/frontend/src/components/ErrorBoundary.tsx:40:1)",
      "    at div",
      "AssistantMessage@file:///C:/brandy/assets/index.js:1:200",
      "    at C:\\brandy\\index.js:1:1",
      "    at ~/x.js",
    ].join("\n");
    expect(componentNames(stack)).toEqual(["ToolCard", "ErrorBoundary", "div", "AssistantMessage"]);
    const many = Array.from({ length: 12 }, (_, i) => `    at C${i} (x)`).join("\n");
    expect(componentNames(many)).toHaveLength(8);
  });
});

describe("records", () => {
  it("collapses repeats and keeps the last 20", () => {
    for (let i = 0; i < 50; i++) recordUiError("transcript-row", new TypeError("x is undefined"));
    expect(uiErrors()).toHaveLength(1);
    expect(uiErrors()[0]).toMatchObject({ region: "transcript-row", name: "TypeError", count: 50 });

    recordUiError("tool-card", new Error("x is undefined"));
    recordUiError("transcript-row", new TypeError("x is undefined"));
    expect(uiErrors().map((record) => [record.region, record.count])).toEqual([
      ["transcript-row", 50],
      ["tool-card", 1],
      ["transcript-row", 1],
    ]);

    for (let i = 0; i < 30; i++) recordUiError(`region-${i}`, new Error("boom"));
    const records = uiErrors();
    expect(records).toHaveLength(20);
    expect(records[0]?.region).toBe("region-10");
    expect(records.at(-1)?.region).toBe("region-29");
  });

  it("logs each record to the console with its region", () => {
    const error = new Error("boom");
    recordUiError("markdown", error);
    expect(consoleError).toHaveBeenCalledExactlyOnceWith("[ui-error:markdown]", error);
  });

  it("puts no location in the report's error section", () => {
    recordUiError(
      "tool-card",
      new Error(
        "read /Users/ana/a.ts, /home/ana/b.ts, C:\\c.ts, ~/d.ts and http://localhost:5173/e.ts",
      ),
      "    at ToolCard (http://localhost:5173/src/ToolCard.tsx:1:1)\n    at Row (/home/ana/x.tsx:2:2)",
    );
    recordUiError(
      "tool-card",
      new Error(
        "read /Users/ana/a.ts, /home/ana/b.ts, C:\\c.ts, ~/d.ts and http://localhost:5173/e.ts",
      ),
    );
    const report = supportReport(null, uiErrors());
    expect(report).toContain("Recent interface errors");
    expect(report).toContain("tool-card Error: read …, …, …, … and …");
    expect(report).toContain("(×2, last ");
    expect(report).toContain("in ToolCard < Row");
    for (const marker of FORBIDDEN) expect(report).not.toContain(marker);
  });
});
