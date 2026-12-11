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

/**
 * Splits text to read into parts of at most `limit` characters, ending at
 * the end of a sentence where there is one. A sentence longer than the limit
 * is cut at a comma or a space, and otherwise at the limit.
 */
export function speechChunks(text: string, limit = SPEECH_CHUNK_CHARS): string[] {
  const chunks: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    let cut = lastMatch(rest, SENTENCE_END, limit);
    if (cut <= 0) cut = lastMatch(rest, SOFT_BREAK, limit);
    if (cut <= 0) {
      cut = limit;
      // Keep a surrogate pair whole.
      const code = rest.charCodeAt(cut - 1);
      if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
    }
    const chunk = rest.slice(0, cut).trim();
    if (chunk) chunks.push(chunk);
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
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
