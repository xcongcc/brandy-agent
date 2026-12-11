import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

/** One request reads about this much text; Go refuses more than 4096 characters. */
export const SPEECH_CHUNK_CHARS = 500;

type Node = { type: string; value?: string; url?: string; children?: Node[] };

/** Blocks that are shown but not read: code, raw HTML and comments, link definitions, rules. */
const SKIPPED = new Set([
  "code",
  "html",
  "definition",
  "footnoteDefinition",
  "footnoteReference",
  "image",
  "imageReference",
  "thematicBreak",
  "yaml",
]);

/** The text of an inline run. A link reads as its text, unless that is only its address. */
function inline(node: Node): string {
  if (SKIPPED.has(node.type)) return "";
  if (node.type === "break") return "\n";
  if (node.type === "text" || node.type === "inlineCode") return node.value ?? "";
  const text = (node.children ?? []).map(inline).join("");
  if (node.type === "link" && (text === node.url || /^[a-z][a-z0-9+.-]*:\/\//i.test(text))) {
    return "";
  }
  return text;
}

/** One line of read text per paragraph, heading, list item, and table row. */
function blocks(node: Node, out: string[]): void {
  if (SKIPPED.has(node.type)) return;
  if (node.type === "paragraph" || node.type === "heading") {
    out.push(inline(node));
    return;
  }
  if (node.type === "tableRow") {
    out.push((node.children ?? []).map(inline).join(", "));
    return;
  }
  for (const child of node.children ?? []) blocks(child, out);
}

/**
 * The text of a Markdown reply as it is read aloud, taken from the parsed
 * document: no code blocks (fenced or indented, quoted or in a list), raw
 * HTML, comments, images, link addresses, link definitions, or Markdown
 * marks. Link text and inline code stay. Empty when nothing is left to read.
 */
export function speechText(markdown: string): string {
  const tree = fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  }) as Node;
  const lines: string[] = [];
  blocks(tree, lines);
  return lines
    .map((line) =>
      line
        .split("\n")
        .map((part) => part.replace(/[ \t]+/g, " ").trim())
        .filter(Boolean)
        .join("\n"),
    )
    .filter(Boolean)
    .join("\n");
}

const SENTENCE_END = /[。！？!?；;…\n]|\.(?=\s|$)/;
const SOFT_BREAK = /[，、,：:\s]/;

// Han, kana and hangul: one character is about a syllable, where a Latin
// letter is a fraction of one.
const WIDE = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;

/**
 * A voice session speaks one part as one turn, and a turn has a hard limit
 * of about 40 seconds of audio. These parts aim at about half of that: a
 * wide character counts as SESSION_WIDE_COST, any other as one.
 */
export const SESSION_CHUNK_COST = 240;
export const SESSION_WIDE_COST = 3;

/** The length of the longest start of `text` that costs at most `limit`. */
function within(text: string, limit: number, wide: number): number {
  if (wide === 1) return Math.min(text.length, limit);
  let cost = 0;
  for (let i = 0; i < text.length; i++) {
    cost += WIDE.test(text[i]!) ? wide : 1;
    if (cost > limit) return Math.max(i, 1);
  }
  return text.length;
}

/**
 * Takes the first part of text to read: at most `limit` characters, ending
 * at the end of a sentence where there is one. A sentence longer than the
 * limit is cut at a comma or a space, and otherwise at the limit. With
 * `wide`, the limit is a cost and a wide character costs that much.
 */
export function firstChunk(
  text: string,
  limit = SPEECH_CHUNK_CHARS,
  wide = 1,
): { chunk: string; rest: string } {
  const all = text.trim();
  const fits = within(all, limit, wide);
  if (fits >= all.length) return { chunk: all, rest: "" };
  let cut = lastMatch(all, SENTENCE_END, fits);
  if (cut <= 0) cut = lastMatch(all, SOFT_BREAK, fits);
  if (cut <= 0) {
    cut = fits;
    // Keep a surrogate pair whole.
    const code = all.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff && cut > 1) cut -= 1;
  }
  return { chunk: all.slice(0, cut).trim(), rest: all.slice(cut).trim() };
}

/** Splits text to read into parts, each as `firstChunk` takes it. */
export function speechChunks(text: string, limit = SPEECH_CHUNK_CHARS, wide = 1): string[] {
  const chunks: string[] = [];
  let rest = text;
  for (;;) {
    const next = firstChunk(rest, limit, wide);
    if (next.chunk) chunks.push(next.chunk);
    if (!next.rest) return chunks;
    rest = next.rest;
  }
}

/**
 * The length of the start of `text` that ends with its last finished
 * sentence: what can be read of a reply that is still being written.
 */
export function sentenceEnd(text: string): number {
  return lastMatch(text, SENTENCE_END, text.length);
}

/** The index just after the first end of a sentence at or after `from`, or `from` when there is none. */
export function sentenceAfter(text: string, from: number): number {
  const match = SENTENCE_END.exec(text.slice(from));
  return match ? from + match.index + match[0].length : from;
}

/** The index just after the last match of `pattern` that ends within `limit` characters. */
function lastMatch(text: string, pattern: RegExp, limit: number): number {
  const global = new RegExp(pattern.source, "g");
  const head = text.slice(0, limit);
  let last = 0;
  for (let match = global.exec(head); match; match = global.exec(head)) {
    last = match.index + match[0].length;
    if (match[0].length === 0) global.lastIndex += 1;
  }
  return last;
}
