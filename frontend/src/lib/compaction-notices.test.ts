import { afterEach, describe, expect, it } from "vitest";

import { COMPACTION_ABORTED, compactionNotice, compactionReasonText } from "./compaction-notices";
import { setLocale } from "./i18n";

afterEach(() => setLocale("en"));

// The errorMessage texts of pi's compaction_end (agent-session.js).
describe("compactionNotice", () => {
  it("says what to do when there is nothing to compact", () => {
    for (const text of [
      "Compaction failed: Nothing to compact (session too small)",
      "Compaction failed: Already compacted",
    ]) {
      const notice = compactionNotice(text);
      expect(notice.compactAgain, text).toBe(false);
      expect(notice.text, text).not.toBe(text);
    }
  });

  it("explains a failed overflow recovery and offers to compact again", () => {
    const notice = compactionNotice(
      "Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.",
    );
    expect(notice.compactAgain).toBe(true);
    expect(notice.text).toContain("Settings → Models and providers");
  });

  it("keeps pi's reason in failures it wraps", () => {
    expect(compactionNotice("Context overflow recovery failed: 500 upstream").text).toBe(
      "The context overflowed and pi could not compact it: 500 upstream",
    );
    expect(compactionNotice("Auto-compaction failed: timeout").text).toBe(
      "Automatic compaction failed: timeout",
    );
    expect(compactionNotice("Compaction failed: No model selected").text).toBe(
      "Compaction failed: No model selected",
    );
  });

  it("reports a stopped compaction and shows unknown texts as is", () => {
    expect(compactionNotice(COMPACTION_ABORTED)).toEqual({
      text: "Compaction stopped. The context did not change.",
      compactAgain: true,
    });
    expect(compactionNotice("something new")).toEqual({
      text: "something new",
      compactAgain: true,
    });
  });

  it("translates the notices", () => {
    setLocale("zh");
    expect(compactionNotice("Auto-compaction failed: timeout").text).toBe("自动压缩失败：timeout");
    expect(compactionNotice("Compaction failed: Already compacted").text).toContain("已经压缩过");
  });
});

describe("compactionReasonText", () => {
  it("describes pi's reasons and shows an unknown one as is", () => {
    expect(compactionReasonText("manual")).toBe("Compacting the context as requested");
    expect(compactionReasonText("threshold")).toBe(
      "The context reached the compaction threshold; pi is compacting it",
    );
    expect(compactionReasonText("overflow")).toContain("did not fit in the context window");
    expect(compactionReasonText("custom")).toBe("custom");
    expect(compactionReasonText(undefined)).toBe("");
  });
});
