import { afterEach, describe, expect, it } from "vitest";

import { formatShortcut, isMac, matchesShortcut, setPlatform } from "./platform";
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

const keydown = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);

describe("matchesShortcut", () => {
  it("uses Command for Mod on macOS and leaves Ctrl+letter to text editing", () => {
    setPlatform("darwin");
    for (const key of ["b", "f", "k"]) {
      expect(matchesShortcut(keydown({ key, metaKey: true }), `Mod+${key.toUpperCase()}`)).toBe(
        true,
      );
      expect(matchesShortcut(keydown({ key, ctrlKey: true }), `Mod+${key.toUpperCase()}`)).toBe(
        false,
      );
      expect(
        matchesShortcut(keydown({ key, metaKey: true, ctrlKey: true }), `Mod+${key.toUpperCase()}`),
      ).toBe(false);
    }
  });

  it.each(["windows", "linux"])("uses Ctrl for Mod on %s", (platform) => {
    setPlatform(platform);
    expect(matchesShortcut(keydown({ key: "b", ctrlKey: true }), "Mod+B")).toBe(true);
    expect(matchesShortcut(keydown({ key: "b", metaKey: true }), "Mod+B")).toBe(false);
    expect(matchesShortcut(keydown({ key: "b", ctrlKey: true, metaKey: true }), "Mod+B")).toBe(
      false,
    );
  });

  it.each([
    ["darwin", { metaKey: true }],
    ["windows", { ctrlKey: true }],
    ["linux", { ctrlKey: true }],
  ])("checks Alt and Shift exactly (%s)", (platform, mod) => {
    setPlatform(platform);
    // AltGr arrives as Ctrl+Alt on Windows.
    expect(matchesShortcut(keydown({ key: "k", ...mod, altKey: true }), "Mod+K")).toBe(false);
    expect(matchesShortcut(keydown({ key: "K", ...mod, shiftKey: true }), "Mod+K")).toBe(false);
    expect(matchesShortcut(keydown({ key: "T", ...mod, shiftKey: true }), "Mod+Shift+T")).toBe(
      true,
    );
    expect(matchesShortcut(keydown({ key: "t", ...mod }), "Mod+Shift+T")).toBe(false);
    expect(
      matchesShortcut(keydown({ key: "p", code: "KeyP", ...mod, altKey: true }), "Mod+Alt+P"),
    ).toBe(true);
    expect(matchesShortcut(keydown({ key: "Enter", ...mod }), "Mod+Enter")).toBe(true);
    expect(matchesShortcut(keydown({ key: ",", ...mod }), "Mod+,")).toBe(true);
    expect(matchesShortcut(keydown({ key: "k" }), "Mod+K")).toBe(false);
  });

  it("falls back to the physical key when the layout types a non-ASCII character", () => {
    setPlatform("linux");
    expect(matchesShortcut(keydown({ key: "л", code: "KeyK", ctrlKey: true }), "Mod+K")).toBe(true);
    expect(matchesShortcut(keydown({ key: "б", code: "Comma", ctrlKey: true }), "Mod+,")).toBe(
      true,
    );
    expect(matchesShortcut(keydown({ key: "л", code: "KeyK", ctrlKey: true }), "Mod+L")).toBe(
      false,
    );
    setPlatform("darwin");
    // Option+P types "π" on a US Mac layout.
    expect(
      matchesShortcut(
        keydown({ key: "π", code: "KeyP", metaKey: true, altKey: true }),
        "Mod+Alt+P",
      ),
    ).toBe(true);
  });
});

// Shortcut hints follow Bootstrap.platform, so a literal macOS modifier would show on Windows
// and Linux. Format shortcuts with formatShortcut instead.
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
