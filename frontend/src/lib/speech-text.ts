/** One request reads about this much text; Go refuses more than 4096 characters. */
export const SPEECH_CHUNK_CHARS = 500;

/**
 * The text of a Markdown reply as it is read aloud: no code blocks, images,
 * link addresses, HTML tags, or Markdown marks. Link text and inline code
 * stay. Empty when nothing is left to read.
 */
export function speechText(markdown: string): string {
  const lines: string[] = [];
  let fence = "";
  for (const raw of markdown.replaceAll("\r\n", "\n").split("\n")) {
    const open = /^\s{0,3}(`{3,}|~{3,})/.exec(raw);
    if (fence) {
      if (open && open[1]![0] === fence[0] && open[1]!.length >= fence.length) fence = "";
      continue;
    }
    if (open) {
      fence = open[1]!;
      continue;
    }
    // Table rules and thematic breaks say nothing.
    if (raw.includes("|") && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(raw)) continue;
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(raw)) continue;
    let line = raw
      .replace(/^\s{0,3}#{1,6}\s+/, "")
      .replace(/^(\s*>)+\s?/, "")
      .replace(/^\s*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, "");
    line = line
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/!\[[^\]]*\]\[[^\]]*\]/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
      .replace(/<(https?:\/\/[^>\s]+)>/g, "")
      .replace(/<\/?[A-Za-z][^>]*>/g, "")
      .replace(/<!--.*?-->/g, "")
      .replace(/`+([^`]*)`+/g, "$1")
      .replace(/(\*\*\*|___|\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, "$2")
      .replace(/(^|[^\w*])[*_](?=\S)([^*_]+?)(?<=\S)[*_](?![\w*])/g, "$1$2");
    if (line.includes("|")) {
      line = line
        .replace(/^\s*\|/, "")
        .replace(/\|\s*$/, "")
        .replace(/\s*\|\s*/g, ", ");
    }
    lines.push(line.replace(/[ \t]+/g, " ").trim());
  }
  return lines
    .join("\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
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
