/**
 * The most characters of focus text a manual compaction sends to pi. Go's
 * `agent.MaxCompactFocus` matches it and cuts longer text by rune, so the
 * page counts code points (one per rune), not UTF-16 units.
 */
export const COMPACT_FOCUS_LIMIT = 4000;

/** The focus as pi receives it: trimmed. */
export function cleanFocus(focus: string): string {
  return focus.trim();
}

/**
 * The number of characters Go counts in the cleaned focus: code points, so a
 * surrogate pair counts once. This is not what a person sees as one character
 * (an emoji sequence is several), but it is the unit of the limit.
 */
export function focusLength(focus: string): number {
  const text = cleanFocus(focus);
  let n = 0;
  for (let i = 0; i < text.length; i++, n++) {
    if (text.codePointAt(i)! > 0xffff) i++;
  }
  return n;
}
