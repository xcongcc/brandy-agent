import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

/**
 * Keyboard navigation for a WAI-ARIA tree with one tab stop (roving tabindex).
 * The pure part, `treeMove`, maps a key to a move over the visible items; the
 * hook keeps the tab stop and moves focus. Base UI has no tree primitive.
 */

/** One visible tree item, in display order. */
export type TreeNode = {
  id: string;
  /** The parent item's id; none for a top-level item. */
  parent?: string;
  /** Whether the item can be expanded (it is a parent, even without children). */
  expandable: boolean;
  expanded: boolean;
};

export type TreeMove =
  | { kind: "focus"; id: string }
  | { kind: "expand"; id: string }
  | { kind: "collapse"; id: string };

/**
 * The move for `key` on the item `current`, or null when the key does nothing
 * there. Up/Down move between visible items, Home/End to the first and last.
 * Right expands a collapsed parent or moves to its first child; Left collapses
 * an expanded parent or moves to the item's parent.
 */
export function treeMove(
  nodes: readonly TreeNode[],
  current: string,
  key: string,
): TreeMove | null {
  const index = nodes.findIndex((node) => node.id === current);
  if (index < 0) return nodes[0] ? { kind: "focus", id: nodes[0].id } : null;
  const node = nodes[index]!;
  const focus = (target: TreeNode | undefined): TreeMove | null =>
    target && target.id !== current ? { kind: "focus", id: target.id } : null;
  switch (key) {
    case "ArrowDown":
      return focus(nodes[index + 1]);
    case "ArrowUp":
      return focus(nodes[index - 1]);
    case "Home":
      return focus(nodes[0]);
    case "End":
      return focus(nodes.at(-1));
    case "ArrowRight":
      if (!node.expandable) return null;
      if (!node.expanded) return { kind: "expand", id: node.id };
      return nodes[index + 1]?.parent === node.id ? focus(nodes[index + 1]) : null;
    case "ArrowLeft":
      if (node.expandable && node.expanded) return { kind: "collapse", id: node.id };
      return node.parent ? focus(nodes.find((item) => item.id === node.parent)) : null;
    default:
      return null;
  }
}

/**
 * The item that takes over when `id` left the tree (a deleted chat): the item
 * now at its old index, else the one before it, else its parent.
 */
export function replacementFor(
  before: readonly TreeNode[],
  after: readonly TreeNode[],
  id: string,
): string | null {
  const index = before.findIndex((node) => node.id === id);
  if (index < 0) return null;
  const parent = before[index]!.parent;
  return (
    after[index]?.id ??
    after[index - 1]?.id ??
    (parent && after.some((node) => node.id === parent) ? parent : null)
  );
}

/**
 * The roving tab stop of a tree. `tabStop` is the item that takes Tab: the
 * last focused item while it is visible, otherwise `fallback`, otherwise the
 * first item. `itemRef(id)` registers an item element; `onKeyDown` goes on the
 * tree and handles the navigation keys of `treeMove`.
 */
export function useRovingTree({
  nodes,
  fallback,
  onExpand,
}: {
  nodes: readonly TreeNode[];
  fallback?: string;
  onExpand: (id: string, expanded: boolean) => void;
}) {
  const [last, setLast] = useState<string | null>(null);
  const elements = useRef(new Map<string, HTMLElement>());
  const visible = (id: string | null | undefined): id is string =>
    Boolean(id) && nodes.some((node) => node.id === id);
  const tabStop = visible(last) ? last : visible(fallback) ? fallback : (nodes[0]?.id ?? null);

  const focusItem = useCallback((id: string) => {
    elements.current.get(id)?.focus();
  }, []);

  // When the remembered item leaves the tree with focus on it (Delete, then
  // the list refresh), focus would fall to `body`; a neighbour takes it.
  const previous = useRef(nodes);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = nodes;
    if (!last || nodes.some((node) => node.id === last)) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const next = replacementFor(before, nodes, last);
    if (!next) return;
    setLast(next);
    focusItem(next);
  }, [nodes, last, focusItem]);

  const itemRef = useCallback(
    (id: string) => (el: HTMLElement | null) => {
      if (el) elements.current.set(id, el);
      else elements.current.delete(id);
    },
    [],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, current: string) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const move = treeMove(nodes, current, event.key);
    if (!move) return;
    event.preventDefault();
    if (move.kind === "focus") focusItem(move.id);
    else onExpand(move.id, move.kind === "expand");
  };

  return {
    tabStop,
    /** Call from an item's focus handler, so Tab returns to it. */
    remember: setLast,
    focusItem,
    itemRef,
    onKeyDown,
  };
}
