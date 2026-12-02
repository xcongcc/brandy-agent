/**
 * Interface errors caught by error boundaries and the global handlers.
 *
 * Records stay in memory for this page only and feed the support report. They
 * keep operational metadata: the region, the error type, a redacted message,
 * and component names. They never keep props, item data, paths, or URLs.
 */

export type UiErrorRecord = {
  /** First time this error was recorded (ISO 8601). */
  time: string;
  /** Last time a repeat of it was recorded (ISO 8601). */
  lastTime: string;
  /** How many times it was recorded in a row. */
  count: number;
  region: string;
  name: string;
  message: string;
  components: string[];
};

const MAX_RECORDS = 20;
const MAX_MESSAGE = 160;
const MAX_COMPONENTS = 8;
const GAP = "…";

const records: UiErrorRecord[] = [];

/** Logs an interface error to the console and keeps a redacted record of it. */
export function recordUiError(region: string, error: unknown, componentStack?: string | null) {
  console.error(`[ui-error:${region}]`, error);
  const name = errorName(error);
  const message = redactMessage(rawMessage(error));
  const now = new Date().toISOString();
  const newest = records.at(-1);
  if (newest && newest.region === region && newest.name === name && newest.message === message) {
    newest.count += 1;
    newest.lastTime = now;
    return;
  }
  records.push({
    time: now,
    lastTime: now,
    count: 1,
    region,
    name,
    message,
    components: componentNames(componentStack),
  });
  if (records.length > MAX_RECORDS) records.splice(0, records.length - MAX_RECORDS);
}

/** The recorded errors, oldest first. */
export function uiErrors(): UiErrorRecord[] {
  return records.map((record) => ({ ...record, components: [...record.components] }));
}

/** Clears the records. Tests use it; the app keeps them for the page's lifetime. */
export function clearUiErrors() {
  records.length = 0;
}

function errorName(error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error;
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : "Error";
}

function rawMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "";
}

/**
 * Removes data from an error message: quoted text, JSON snippets, paths, and
 * URLs become "…", and the result is capped at 160 characters.
 */
export function redactMessage(message: string): string {
  let text = message.replace(/\s+/g, " ").trim();
  text = redactLocations(text);
  text = text.replace(/"[^"]*"|'[^']*'|`[^`]*`/g, GAP);
  // A JSON parse error may show the input after its first colon.
  if (/JSON/.test(text)) {
    const colon = text.indexOf(":");
    if (colon >= 0) text = `${text.slice(0, colon + 1)} ${GAP}`;
  }
  if (text.length > MAX_MESSAGE) text = `${text.slice(0, MAX_MESSAGE - 1)}${GAP}`;
  return text;
}

/** Replaces URLs, absolute and home paths, and UNC paths with "…". */
export function redactLocations(text: string): string {
  return (
    text
      // URLs, including file:// and local bundle URLs.
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'`()]*/gi, GAP)
      // Windows drive paths.
      .replace(/\b[A-Za-z]:\\[^\s"'`(),;]*/g, GAP)
      // UNC paths, home paths, and POSIX absolute paths, only at the start of a
      // word so "a/b" and "x / y" stay.
      .replace(
        /(^|[\s"'`(=,[])(\\\\[^\s"'`(),;]+|~\/[^\s"'`(),;]*|\/[^\s"'`(),;/][^\s"'`(),;]*)/g,
        `$1${GAP}`,
      )
  );
}

/** Component names from a React component stack, innermost first. */
export function componentNames(stack?: string | null): string[] {
  if (!stack) return [];
  const names: string[] = [];
  for (const line of stack.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^at\s+([^\s(]+)/.exec(trimmed) ?? /^([^@\s]+)@/.exec(trimmed);
    const name = match?.[1];
    if (!name || !/^[A-Za-z_$][\w$.]*$/.test(name)) continue;
    names.push(name);
    if (names.length >= MAX_COMPONENTS) break;
  }
  return names;
}
