import { matchesShortcut } from "../lib/platform";

/**
 * The window keyboard shortcuts, keyed by the menu command each one runs. A spec
 * equals the native menu accelerator for the same command in `menu.go`, with
 * Mod for CmdOrCtrl, so the menu, the palette hint, and the window handler name
 * the same keys.
 */
export const shortcuts = {
  commandPalette: "Mod+K",
  toggleSidebar: "Mod+B",
  toggleChanges: "Mod+Shift+G",
  sessionTree: "Mod+Shift+T",
  compact: "Mod+Shift+C",
  modelPicker: "Mod+Shift+M",
  settings: "Mod+,",
  newChat: "Mod+N",
  openProject: "Mod+O",
  find: "Mod+F",
  previousReply: "Mod+[",
  nextReply: "Mod+]",
} as const;

export type ShortcutCommand = keyof typeof shortcuts;

/** Returns the menu command whose shortcut the keydown is, if any. */
export function shortcutCommand(e: KeyboardEvent): ShortcutCommand | undefined {
  return (Object.keys(shortcuts) as ShortcutCommand[]).find((command) =>
    matchesShortcut(e, shortcuts[command]),
  );
}
