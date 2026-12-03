import { describe, expect, it } from "vitest";

import { replacementFor, treeMove, type TreeNode } from "./use-roving-tree";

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

describe("replacementFor", () => {
  const without = (id: string) => nodes.filter((node) => node.id !== id);
  it.each([
    ["a1", "a2"], // the item now at its old index
    ["c", "b"], // the last item: the one before it
    ["gone", null],
  ])("%s → %s", (id, expected) => {
    expect(replacementFor(nodes, without(id), id)).toBe(expected);
  });

  it("falls back to the parent when nothing else is left", () => {
    const before: TreeNode[] = [
      { id: "p", expandable: true, expanded: true },
      { id: "p1", parent: "p", expandable: false, expanded: false },
    ];
    expect(replacementFor(before, [], "p1")).toBeNull();
    expect(replacementFor(before, [before[0]!], "p1")).toBe("p");
  });
});
