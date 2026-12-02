import { afterEach, describe, expect, it, vi } from "vitest";

import { getLocale, initShellLocale, localeOf, setLocale, t, type MessageKey } from "./i18n";

const shell = vi.hoisted(() => ({ inside: false, locale: "en" }));
vi.mock("mygo-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("mygo-runtime")>()),
  isMyGo: () => shell.inside,
  locale: () => shell.locale,
}));

afterEach(() => setLocale("en"));

describe("i18n", () => {
  it("translates known copy and keeps unknown copy", () => {
    setLocale("zh");
    expect(getLocale()).toBe("zh");
    expect(document.documentElement.lang).toBe("zh-Hans");
    expect(t("New chat")).toBe("新对话");
    // A cast on purpose: the type rejects unknown copy, and this checks the runtime fallback.
    const unknown = "a string that is not translated" as MessageKey;
    expect(t(unknown)).toBe("a string that is not translated");
  });

  it("fills placeholders in translated copy", () => {
    setLocale("zh");
    expect(t("{count} files", { count: 3 })).toBe("3 个文件");
    expect(t("Revert {path}?", { path: "a.ts" })).toBe("还原 a.ts？");
  });
});

describe("localeOf", () => {
  it.each([
    [["zh"], "zh"],
    [["zh-Hans-CN"], "zh"],
    [["zh-Hant"], "zh"],
    [["zh-TW"], "zh"],
    [["zh_CN.UTF-8"], "zh"],
    [["en-GB"], "en"],
    [["fr", "zh-Hans"], "zh"],
    [["ja", "en-US", "zh"], "en"],
    [["fr", "de"], "en"],
    [[], "en"],
  ])("%j gives %s", (tags, want) => {
    expect(localeOf(tags)).toBe(want);
  });
});

describe("initShellLocale", () => {
  afterEach(() => {
    shell.inside = false;
    shell.locale = "en";
  });

  it.each([
    ["zh-Hans", "zh"],
    ["zh-Hant", "zh"],
    ["en", "en"],
  ])("maps the shell's %s to %s", (tag, want) => {
    shell.inside = true;
    shell.locale = tag;
    initShellLocale();
    expect(getLocale()).toBe(want);
  });

  it("does nothing outside the shell", () => {
    setLocale("zh");
    shell.locale = "en";
    initShellLocale();
    expect(getLocale()).toBe("zh");
  });
});
