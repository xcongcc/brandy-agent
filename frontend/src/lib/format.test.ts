import { afterEach, describe, expect, it } from "vitest";

import { relativeTime } from "./format";
import { setLocale } from "./i18n";

afterEach(() => setLocale("en"));

describe("relativeTime", () => {
  it.each([
    ["en", "just now"],
    ["zh", "刚刚"],
  ])("says the last minute in %s", (locale, text) => {
    setLocale(locale);
    expect(relativeTime(new Date().toISOString())).toBe(text);
  });

  it("uses the app language for longer spans", () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
    setLocale("zh");
    expect(relativeTime(twoHoursAgo)).toBe("2小时前");
    setLocale("en");
    expect(relativeTime(twoHoursAgo)).toBe("2 hours ago");
  });
});
