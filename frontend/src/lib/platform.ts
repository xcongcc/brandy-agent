let platform = "";

/**
 * Sets the platform from `Bootstrap.platform` (Go `runtime.GOOS`). App calls
 * it before the first render that can show a shortcut; the platform does not
 * change while the app runs. Before that the platform is treated as not
 * macOS, which no screen notices because the loading and error screens show
 * no shortcuts.
 */
export function setPlatform(next: string): void {
  platform = next;
}

export function isMac(): boolean {
  return platform === "darwin";
}

export function isWindows(): boolean {
  return platform === "windows";
}

const macGlyphs: Record<string, string> = { Mod: "⌘", Shift: "⇧", Alt: "⌥" };
const otherNames: Record<string, string> = { Mod: "Ctrl", Shift: "Shift", Alt: "Alt" };

/**
 * Formats a shortcut for display: "Mod+Shift+T" is "⌘⇧T" on macOS and
 * "Ctrl+Shift+T" on Windows and Linux. The modifiers are Mod, Shift, and Alt;
 * the key is kept as written, so "Mod+," and "Mod+Enter" work.
 */
export function formatShortcut(spec: string): string {
  const parts = spec.split("+");
  const key = parts.pop() ?? "";
  if (isMac()) return parts.map((part) => macGlyphs[part] ?? part).join("") + key;
  return [...parts.map((part) => otherNames[part] ?? part), key].join("+");
}

const codeKeys: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
};

/**
 * The key a shortcut names for this event: `e.key`, or the physical key from
 * `e.code` when `e.key` is not ASCII (a Cyrillic or Greek layout, or the
 * character that Option+letter types on macOS), so "Mod+K" still matches there.
 */
function eventKey(e: KeyboardEvent): string {
  if (/^[\x20-\x7e]$/.test(e.key) || e.key.length > 1) return e.key.toLowerCase();
  const letter = /^Key([A-Z])$/.exec(e.code) ?? /^Digit(\d)$/.exec(e.code);
  if (letter) return letter[1]!.toLowerCase();
  return codeKeys[e.code] ?? e.key.toLowerCase();
}

/**
 * Reports whether a keydown is the shortcut that `formatShortcut` displays for
 * the same spec. Mod is Command on macOS and Ctrl on Windows and Linux, like the
 * native menu's CmdOrCtrl accelerators. Every modifier must match exactly: on
 * macOS, Ctrl+B, Ctrl+F, and Ctrl+K stay text editing in fields, and on Windows
 * AltGr (Ctrl+Alt) does not fire a Mod shortcut.
 */
export function matchesShortcut(e: KeyboardEvent, spec: string): boolean {
  const parts = spec.split("+");
  // "Mod++" would name the plus key; no shortcut uses it.
  const key = parts.pop() ?? "";
  const mod = parts.includes("Mod");
  const mac = isMac();
  if (e.metaKey !== (mac && mod)) return false;
  if (e.ctrlKey !== (!mac && mod)) return false;
  if (e.altKey !== parts.includes("Alt")) return false;
  if (e.shiftKey !== parts.includes("Shift")) return false;
  return eventKey(e) === key.toLowerCase();
}
