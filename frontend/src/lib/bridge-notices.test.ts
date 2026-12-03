import { afterEach, describe, expect, it } from "vitest";

import { localizeNotice } from "./bridge-notices";
import { setLocale } from "./i18n";

afterEach(() => setLocale("en"));

describe("localizeNotice", () => {
  it("translates the bridge's companion notices and keeps other text", () => {
    setLocale("zh");
    expect(localizeNotice("Reopen this chat to apply companion Lint fixer")).toBe(
      "重新打开此对话后才会应用伙伴 Lint fixer",
    );
    expect(
      localizeNotice(
        "Companion Lint fixer changed; it applies again after the project's trust review",
      ),
    ).toBe("伙伴 Lint fixer 已变化，项目通过信任审核后才会再次应用");
    expect(localizeNotice("Plan mode off.")).toBe("Plan mode off.");
    setLocale("en");
    expect(localizeNotice("Reopen this chat to apply companion A")).toBe(
      "Reopen this chat to apply companion A",
    );
  });
});
