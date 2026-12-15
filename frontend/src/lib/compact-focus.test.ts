import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import { COMPACT_FOCUS_LIMIT, cleanFocus, focusLength } from "./compact-focus";

it("counts the trimmed focus in code points, as Go counts runes", () => {
  expect(cleanFocus("  keep the tests \n")).toBe("keep the tests");
  expect(focusLength("  压缩  ")).toBe(2);
  // One astral character is two UTF-16 units and one rune.
  expect(focusLength("😀")).toBe(1);
  expect(focusLength("")).toBe(0);
});

it("uses the limit Go enforces", () => {
  // Under jsdom, `URL` resolves against the page, so derive the path from the module path.
  const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
  const go = readFileSync(join(root, "internal/agent/manager.go"), "utf8");
  expect(go.match(/const MaxCompactFocus = (\d+)/)?.[1]).toBe(String(COMPACT_FOCUS_LIMIT));
});
