import { afterEach, describe, expect, it } from "vitest";

import {
  companionNotice,
  DELETE_NOTICES,
  GRANTS_DAMAGED,
  PLAN_CHANGED,
  PLAN_REVIEW_INVALID,
  SLIM_NOTICES,
  thresholdFailedNotice,
} from "../../../internal/bridge/bridge";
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

  it("translates the threshold compaction's failure notice", () => {
    const notice = thresholdFailedNotice(new Error("boom"));
    setLocale("zh");
    expect(localizeNotice(notice)).toBe("无法开始按阈值压缩：boom");
    setLocale("en");
    expect(localizeNotice(notice)).toBe("Compaction at the threshold could not start: boom");
  });

  it("translates the damaged saved approvals notice", () => {
    setLocale("zh");
    expect(localizeNotice(GRANTS_DAMAGED)).toBe(
      "brandy 无法读取已保存的授权，因此全部不生效。请在「设置 → 审批」中查看。",
    );
  });

  it("translates the plan command's notice", () => {
    setLocale("zh");
    expect(localizeNotice(PLAN_CHANGED)).toBe("计划已变更，请查看最新的计划。");
    setLocale("en");
    expect(localizeNotice(PLAN_CHANGED)).toBe("The plan changed. Review the latest plan.");
    setLocale("zh");
    expect(localizeNotice(PLAN_REVIEW_INVALID)).toBe("无法读取计划审阅内容，未批准任何内容。");
  });

  // The page matches the bridge's exact English. Build the notices with the
  // bridge's own function, so rewording it fails here instead of silently
  // showing English.
  it.each([
    "Lint fixer",
    "a.*(b)+[c]? $1 ^x\\",
    "Deploy changed; it applies again",
    "Reopen this chat to apply companion X",
  ])("translates the bridge's own notices for %s", (name) => {
    setLocale("zh");
    expect(localizeNotice(companionNotice({ reason: "no-hash", name }))).toBe(
      `重新打开此对话后才会应用伙伴 ${name}`,
    );
    expect(localizeNotice(companionNotice({ reason: "changed", name }))).toBe(
      `伙伴 ${name} 已变化，项目通过信任审核后才会再次应用`,
    );
  });

  // Every refusal of the delete command reaches the user translated, except
  // its usage line, which only a malformed command from brandy itself shows.
  it.each(Object.entries(DELETE_NOTICES).filter(([key]) => key !== "usage"))(
    "translates the delete command's %s notice",
    (_key, notice) => {
      setLocale("zh");
      expect(localizeNotice(notice)).not.toBe(notice);
      setLocale("en");
      expect(localizeNotice(notice)).toBe(notice);
    },
  );

  it.each(Object.entries(SLIM_NOTICES).filter(([key]) => key !== "usage"))(
    "translates the slim command's %s notice",
    (_key, notice) => {
      setLocale("zh");
      expect(localizeNotice(notice)).not.toBe(notice);
      setLocale("en");
      expect(localizeNotice(notice)).toBe(notice);
    },
  );
});
