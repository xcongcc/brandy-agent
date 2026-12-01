import { afterEach, describe, expect, it } from "vitest";

import { formatShortcut, isMac, setPlatform } from "./platform";
import { frontendSources } from "./source-files";

afterEach(() => setPlatform(""));

describe("formatShortcut", () => {
  it.each([
    ["Mod+K", "⌘K", "Ctrl+K"],
    ["Mod+Shift+T", "⌘⇧T", "Ctrl+Shift+T"],
    ["Mod+Alt+P", "⌘⌥P", "Ctrl+Alt+P"],
    ["Mod+,", "⌘,", "Ctrl+,"],
    ["Mod+Enter", "⌘Enter", "Ctrl+Enter"],
  ])("formats %s", (spec, mac, other) => {
    setPlatform("darwin");
    expect(isMac()).toBe(true);
    expect(formatShortcut(spec)).toBe(mac);
    for (const platform of ["windows", "linux"]) {
      setPlatform(platform);
      expect(isMac()).toBe(false);
      expect(formatShortcut(spec)).toBe(other);
    }
  });
});

// Shortcut hints follow Bootstrap.platform, so a literal macOS modifier would show on Windows
// and Linux (#42). Format shortcuts with formatShortcut instead.
const sources = frontendSources();
const skipped = new Set(["../lib/platform.ts", "../lib/cn-tables.ts", "../mygo.ts"]);

describe("shortcut display", () => {
  it("reads every source file, stylesheets included", () => {
    expect(Object.keys(sources)).toContain("../lib/i18n.ts");
    expect(
      Object.entries(sources)
        .filter(([, text]) => !text.trim())
        .map(([path]) => path),
    ).toEqual([]);
    expect(sources["../styles.css"]).toMatch(/--ui-scale/);
  });

  it("has no macOS modifier glyph outside lib/platform.ts", () => {
    const found = Object.entries(sources)
      .filter(([path]) => !skipped.has(path))
      .filter(([, text]) => /[⌘⇧⌥]/.test(text))
      .map(([path]) => path);
    expect(found, "Format shortcuts with formatShortcut from lib/platform.ts.").toEqual([]);
  });

  it("does not draw the Command key as an icon in the top bar", () => {
    const topBar = sources["../components/TopBar.tsx"]!;
    expect(topBar).not.toMatch(/import\s*\{[^}]*\bCommand\b[^}]*\}\s*from\s*"lucide-react"/);
  });
});
