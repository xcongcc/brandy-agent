import { t } from "./i18n";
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

/** The Markdown of an assistant message's answer: "" while it is changing or when its text is a preamble. */
export function answerMarkdown(item: Extract<ChatItem, { kind: "assistant" }>): string {
  if (item.live || foldsSteps(item.blocks)) return "";
  return item.blocks
    .filter((block) => block.kind === "text")
    .map((block) => block.text)
    .join("\n\n");
}

/**
 * The assistant messages after the last message from the user, oldest
 * first, with all of their text: a preamble to tool steps is part of what
 * the assistant wrote. `liveStarted` is when the message still being written
 * began. `stopped` says the last one was stopped or failed.
 */
export function runMessages(
  items: ChatItem[],
  liveStarted?: number,
): {
  messages: { id: string; stamp: number; markdown: string; live: boolean }[];
  stopped: boolean;
} {
  const messages = [];
  let stopped = false;
  let from = items.length;
  while (from > 0 && items[from - 1]!.kind !== "user") from--;
  for (const item of items.slice(from)) {
    if (item.kind !== "assistant") continue;
    const stamp = item.live ? liveStarted : item.timestamp ? Date.parse(item.timestamp) : NaN;
    stopped = item.stopReason === "aborted" || item.stopReason === "error" || Boolean(item.error);
    if (stamp === undefined || Number.isNaN(stamp)) continue;
    const markdown = item.blocks
      .filter((block) => block.kind === "text")
      .map((block) => block.text)
      .join("\n\n");
    messages.push({ id: item.id, stamp, markdown, live: Boolean(item.live) });
  }
  return { messages, stopped };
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
    case "plan-approved":
      // The edited plan starts folded, so only the label and the notes are found.
      return [t("Plan approved. Starting."), item.notes].filter(Boolean).join("\n\n");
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
  const lower = text.toLowerCase();
  // Lowercasing never shortens a character, so an equal length means none grew.
  if (lower.length === text.length) return lower;
  let out = "";
  for (const char of text) {
    const folded = char.toLowerCase();
    out += folded.length === char.length ? folded : char;
  }
  return out;
}

/** Normalizes a find query; an empty result means "no search". */
export function findQuery(query: string): string {
  return foldCase(query.trim());
}

// Folded text is cached by row object. Settled rows keep their objects while
// the chat streams, so only the live row and the rows a tool event or a new
// entry rebuilds are folded again.
const folded = new WeakMap<ChatItem, string>();

function foldedText(item: ChatItem): string {
  // The label follows the interface language, so it is not cached by row.
  if (item.kind === "plan-approved") return foldCase(searchableText(item));
  let text = folded.get(item);
  if (text === undefined) {
    text = foldCase(searchableText(item));
    folded.set(item, text);
  }
  return text;
}

/** The indices of the rows whose searchable text contains the query, case-insensitively. */
export function findInTranscript(items: ChatItem[], query: string): number[] {
  const needle = findQuery(query);
  if (!needle) return [];
  const found: number[] = [];
  items.forEach((item, index) => {
    if (foldedText(item).includes(needle)) found.push(index);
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
      // The language label is Markdown chrome, not part of the rendered code.
      if (!value || node.parentElement?.closest('[data-streamdown="code-block-header"]')) continue;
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

const SCROLLING = /(auto|scroll|overlay)/;

/**
 * Scrolls every scroll box between `range` and `within` (exclusive), innermost
 * first, so the range is visible inside each: a code block or table capped in
 * height, or a wide line that scrolls sideways. The outer transcript is left
 * to the caller. Only scroll positions change.
 */
export function revealInScrollers(range: Range, within: Element) {
  const start = range.startContainer;
  let box = start instanceof Element ? start : start.parentElement;
  while (box && box !== within && within.contains(box)) {
    const style = getComputedStyle(box);
    const r = range.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    if (SCROLLING.test(style.overflowY) && box.scrollHeight > box.clientHeight) {
      if (r.top < b.top || r.bottom > b.bottom) {
        box.scrollTop += r.top - b.top - (b.height - r.height) / 2;
      }
    }
    if (SCROLLING.test(style.overflowX) && box.scrollWidth > box.clientWidth) {
      if (r.left < b.left || r.right > b.right) {
        box.scrollLeft += r.left - b.left - (b.width - r.width) / 2;
      }
    }
    box = box.parentElement;
  }
}
