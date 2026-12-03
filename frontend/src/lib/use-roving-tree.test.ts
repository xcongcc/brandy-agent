import { describe, expect, it } from "vitest";

import { treeMove, type TreeNode } from "./use-roving-tree";

// a (expanded) > a1, a2; b (collapsed); c (expanded, no children)
const nodes: TreeNode[] = [
  { id: "a", expandable: true, expanded: true },
  { id: "a1", parent: "a", expandable: false, expanded: false },
  { id: "a2", parent: "a", expandable: false, expanded: false },
  { id: "b", expandable: true, expanded: false },
  { id: "c", expandable: true, expanded: true },
];

describe("treeMove", () => {
  it.each([
    ["a", "ArrowDown", { kind: "focus", id: "a1" }],
    ["a2", "ArrowDown", { kind: "focus", id: "b" }],
    ["c", "ArrowDown", null],
    ["b", "ArrowUp", { kind: "focus", id: "a2" }],
    ["a", "ArrowUp", null],
    ["a2", "Home", { kind: "focus", id: "a" }],
    ["a", "Home", null],
    ["a1", "End", { kind: "focus", id: "c" }],
    ["a", "ArrowRight", { kind: "focus", id: "a1" }],
    ["b", "ArrowRight", { kind: "expand", id: "b" }],
    ["c", "ArrowRight", null],
    ["a1", "ArrowRight", null],
    ["a", "ArrowLeft", { kind: "collapse", id: "a" }],
    ["a2", "ArrowLeft", { kind: "focus", id: "a" }],
    ["b", "ArrowLeft", null],
    ["a1", "x", null],
  ] as const)("%s + %s", (current, key, expected) => {
    expect(treeMove(nodes, current, key)).toEqual(expected);
  });

  it("starts at the first item when the current one was filtered out", () => {
    expect(treeMove(nodes, "gone", "ArrowDown")).toEqual({ kind: "focus", id: "a" });
    expect(treeMove([], "gone", "ArrowDown")).toBeNull();
  });
});
