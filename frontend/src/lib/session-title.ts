import type { Summary } from "../mygo";
import { t } from "./i18n";

// The characters Go's unicode.IsSpace accepts, so strings.Fields and this
// split agree. JavaScript's \s differs (it has U+FEFF and lacks U+0085).
const GO_SPACE = /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/u;

/** Characters in a session title, as titleRunes in internal/sessions. */
export const TITLE_CHARS = 90;

/**
 * Collapses whitespace and cuts to TITLE_CHARS code points with a trailing
 * ellipsis, as oneLine in internal/sessions does for list titles.
 */
export function oneLineTitle(text: string): string {
  const joined = text.split(GO_SPACE).filter(Boolean).join(" ");
  const chars = Array.from(joined);
  if (chars.length <= TITLE_CHARS) return joined;
  return chars.slice(0, TITLE_CHARS - 1).join("") + "…";
}

/** The text of a message's content, as textFromContent in internal/sessions. */
export function userText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (block): block is { type: "text"; text: string } =>
        typeof block === "object" &&
        block !== null &&
        (block as { type?: unknown }).type === "text" &&
        typeof (block as { text?: unknown }).text === "string" &&
        (block as { text: string }).text !== "",
    )
    .map((block) => block.text)
    .join("\n");
}

/**
 * The title of an open session: pi's explicit name, else the first user
 * message in file order, else "New chat". The session list uses the same rule.
 */
export function sessionTitle(session: { name: string; firstMessage: string }): string {
  return session.name || session.firstMessage || t("New chat");
}

/** The title of a session list row or search hit; Go leaves it empty when the session has neither a name nor user text. */
export function summaryTitle(summary: Pick<Summary, "title">): string {
  return summary.title || t("New chat");
}
