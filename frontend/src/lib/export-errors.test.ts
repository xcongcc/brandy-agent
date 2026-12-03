import { afterEach, describe, expect, it } from "vitest";

import { localizeExportError } from "./export-errors";
import { setLocale } from "./i18n";

afterEach(() => setLocale("en"));

// The text below is what internal/agent returns (Manager.exportHtml).
const NO_PATH = "pi did not report where it wrote the export; update pi and try again";

describe("localizeExportError", () => {
  it("shows the missing export path error in Chinese", () => {
    setLocale("zh");
    expect(localizeExportError(NO_PATH)).toBe("pi 没有报告导出文件的位置；请更新 pi 后重试。");
  });

  it("ends the English text with a period and keeps other errors", () => {
    expect(localizeExportError(NO_PATH)).toBe(`${NO_PATH}.`);
    expect(localizeExportError("open the session before exporting it")).toBe(
      "open the session before exporting it",
    );
    setLocale("zh");
    expect(localizeExportError("open the session before exporting it")).toBe(
      "open the session before exporting it",
    );
  });
});
