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
