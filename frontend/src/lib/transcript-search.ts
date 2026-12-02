import type { AssistantBlock, ChatItem } from "./transcript";

/**
 * Reports whether an assistant message folds its text into the thinking row:
 * text in a message that also calls tools is a preamble, not the answer.
 */
export function foldsSteps(blocks: AssistantBlock[]): boolean {
  return (
    blocks.some((block) => block.kind === "tool") &&
    blocks.some((block) => block.kind === "thinking" && block.text)
  );
}

/**
 * The text that find in chat matches for a transcript row: what the row shows
 * without expanding anything. Assistant text is the raw Markdown source, so a
 * query can match syntax that the rendered message does not show.
 * Thinking, folded preambles, and tool calls are collapsed and not searched.
 */
export function searchableText(item: ChatItem): string {
  switch (item.kind) {
    case "user":
      return item.text;
    case "assistant": {
      const answer = foldsSteps(item.blocks)
        ? []
        : item.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : []));
      return [...answer, item.error ?? ""].filter(Boolean).join("\n\n");
    }
    case "branch":
      return item.summary;
    case "note":
      return item.text;
    default:
      return "";
  }
}

/**
 * Lowercases text without changing its length, so offsets found in the folded
 * text are valid in the original. A character whose lowercase form has another
 * length (such as "İ") stays as it is.
 */
export function foldCase(text: string): string {
  let out = "";
  for (const char of text) {
    const lower = char.toLowerCase();
    out += lower.length === char.length ? lower : char;
  }
  return out;
}

/** Normalizes a find query; an empty result means "no search". */
export function findQuery(query: string): string {
  return foldCase(query.trim());
}

/** The indices of the rows whose searchable text contains the query, case-insensitively. */
export function findInTranscript(items: ChatItem[], query: string): number[] {
  const needle = findQuery(query);
  if (!needle) return [];
  const found: number[] = [];
  items.forEach((item, index) => {
    if (foldCase(searchableText(item)).includes(needle)) found.push(index);
  });
  return found;
}

/**
 * DOM ranges for every occurrence of the query inside `[data-find-text]`
 * elements under `root`. The text of one element is read as a whole, so an
 * occurrence that spans formatting (`a **b** c`) gives one range across nodes.
 * The DOM is only read.
 */
export function findRanges(root: Element, query: string): Range[] {
  const needle = findQuery(query);
  if (!needle) return [];
  const document = root.ownerDocument;
  const ranges: Range[] = [];
  const scopes = root.matches("[data-find-text]")
    ? [root]
    : [...root.querySelectorAll("[data-find-text]")];
  for (const scope of scopes) {
    const nodes: Text[] = [];
    const starts: number[] = [];
    let text = "";
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const value = (node as Text).data;
      if (!value) continue;
      nodes.push(node as Text);
      starts.push(text.length);
      text += value;
    }
    const folded = foldCase(text);
    let node = 0;
    for (
      let at = folded.indexOf(needle);
      at !== -1;
      at = folded.indexOf(needle, at + needle.length)
    ) {
      const end = at + needle.length;
      while (node + 1 < nodes.length && starts[node + 1]! <= at) node++;
      let last = node;
      while (last + 1 < nodes.length && starts[last + 1]! < end) last++;
      const range = document.createRange();
      range.setStart(nodes[node]!, at - starts[node]!);
      range.setEnd(nodes[last]!, end - starts[last]!);
      ranges.push(range);
    }
  }
  return ranges;
}
