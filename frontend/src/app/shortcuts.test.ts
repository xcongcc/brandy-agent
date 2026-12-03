import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { setPlatform } from "../lib/platform";
import { shortcutCommand, shortcuts, type ShortcutCommand } from "./shortcuts";

afterEach(() => setPlatform(""));

const keydown = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);

/** The keydown that `spec` names on the current platform. */
function press(spec: string, mac: boolean) {
  const parts = spec.split("+");
  const key = parts.pop()!;
  return keydown({
    key: parts.includes("Shift") ? key.toUpperCase() : key.toLowerCase(),
    metaKey: mac && parts.includes("Mod"),
    ctrlKey: !mac && parts.includes("Mod"),
    altKey: parts.includes("Alt"),
    shiftKey: parts.includes("Shift"),
  });
}

describe("shortcutCommand", () => {
  it.each([
    ["darwin", true],
    ["linux", false],
    ["windows", false],
  ])("matches every shortcut on %s", (platform, mac) => {
    setPlatform(platform);
    for (const [command, spec] of Object.entries(shortcuts)) {
      expect(shortcutCommand(press(spec, mac)), spec).toBe(command);
    }
  });

  it("leaves macOS Ctrl text-editing keys alone", () => {
    setPlatform("darwin");
    for (const key of ["b", "f", "k", "n", "o"]) {
      expect(shortcutCommand(keydown({ key, ctrlKey: true })), key).toBeUndefined();
    }
  });

  it("does not run Find for Mod+Shift+F", () => {
    setPlatform("linux");
    expect(shortcutCommand(keydown({ key: "F", ctrlKey: true, shiftKey: true }))).toBeUndefined();
  });

  it("names the same keys as the native menu accelerators", () => {
    // Under jsdom, `URL` resolves against the page, so derive the path from the module path.
    const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
    const menu = readFileSync(join(root, "menu.go"), "utf8");
    const accelerators = new Map<string, string>();
    for (const match of menu.matchAll(/Accelerator: "([^"]+)", Click: emit\("(\w+)"\)/g)) {
      accelerators.set(match[2]!, match[1]!.replace("CmdOrCtrl", "Mod"));
    }
    for (const command of Object.keys(shortcuts) as ShortcutCommand[]) {
      expect(accelerators.get(command), command).toBe(shortcuts[command]);
    }
  });
});
