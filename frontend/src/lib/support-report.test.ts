import { describe, expect, it } from "vitest";

import type { Diagnostics } from "../mygo";
import { supportReport } from "./support-report";
import type { UiErrorRecord } from "./ui-errors";

const diag: Diagnostics = {
  appVersion: "1.2.3",
  platform: "darwin",
  arch: "arm64",
  dataDir: "/Users/ana/.brandy-agent",
  settings: "/Users/ana/.brandy-agent/settings.json",
  pi: { found: true, compatible: true, checking: false, path: "/usr/bin/pi", version: "1.6.0" },
  settingsBackup: "/Users/ana/.brandy-agent/settings.json.corrupt-1",
  notes: ["note one"],
};

const error: UiErrorRecord = {
  time: "2026-12-02T10:00:00.000Z",
  lastTime: "2026-12-02T10:00:00.000Z",
  count: 1,
  region: "dialog:settings",
  name: "TypeError",
  message: "x is undefined",
  components: ["SettingsDialog", "DialogBoundary"],
};

describe("supportReport", () => {
  it("lists diagnostics and then the recent interface errors", () => {
    expect(supportReport(diag, [error]).split("\n")).toEqual([
      "brandy 1.2.3",
      "macOS arm64",
      "data: /Users/ana/.brandy-agent",
      "settings: /Users/ana/.brandy-agent/settings.json",
      "pi: /usr/bin/pi 1.6.0",
      "pi status: compatible",
      "settings backup: /Users/ana/.brandy-agent/settings.json.corrupt-1",
      "note one",
      "",
      "Recent interface errors",
      "- 2026-12-02T10:00:00.000Z dialog:settings TypeError: x is undefined",
      "  in SettingsDialog < DialogBoundary",
    ]);
  });

  it.each([
    { checking: true, found: true, compatible: true, status: "checking" },
    { checking: false, found: false, compatible: false, status: "not found" },
    { checking: false, found: true, compatible: false, status: "incompatible" },
    { checking: false, found: true, compatible: true, status: "compatible" },
  ])("reports pi status as $status without the raw pi error", ({ status, ...flags }) => {
    const pi = { ...diag.pi, ...flags, error: "private pi error payload" };
    const report = supportReport({ ...diag, pi }, []);
    expect(report.split("\n")).toContain(`pi status: ${status}`);
    expect(report).not.toContain(pi.error);
  });

  it("omits the error section without errors and the diagnostics without them", () => {
    expect(supportReport(diag, [])).not.toContain("Recent interface errors");
    expect(supportReport(null, [error]).startsWith("Recent interface errors")).toBe(true);
  });
});
