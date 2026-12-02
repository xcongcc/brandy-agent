import { afterEach, describe, expect, it } from "vitest";

import { getLocale, setLocale, t, type MessageKey } from "./i18n";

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
