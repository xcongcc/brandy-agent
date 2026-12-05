import type { Diagnostics } from "../mygo";
import { platformName } from "./format";
import type { UiErrorRecord } from "./ui-errors";

/**
 * The plain-text support report: versions, paths, pi status, and the recent
 * interface errors. It never contains prompts, credentials, environment
 * values, or error payloads. The text stays in English for whoever reads it.
 */
export function supportReport(diag: Diagnostics | null, errors: UiErrorRecord[]): string {
  const lines = diag
    ? [
        `brandy ${diag.appVersion}`,
        `${platformName(diag.platform)} ${diag.arch}`,
        `data: ${diag.dataDir}`,
        `settings: ${diag.settings}`,
        `pi: ${diag.pi.path ?? "not found"} ${diag.pi.version ?? ""}`,
        `pi status: ${diag.pi.checking ? "checking" : !diag.pi.found ? "not found" : diag.pi.compatible ? "compatible" : "incompatible"}`,
        diag.settingsError ? `settings error: ${diag.settingsError}` : "",
        diag.settingsBackup ? `settings backup: ${diag.settingsBackup}` : "",
        ...diag.notes,
      ].filter(Boolean)
    : [];
  if (errors.length) {
    if (lines.length) lines.push("");
    lines.push(uiErrorSection(errors));
  }
  return lines.join("\n");
}

/** The "Recent interface errors" section, newest first. */
export function uiErrorSection(errors: UiErrorRecord[]): string {
  const lines = ["Recent interface errors"];
  for (const error of [...errors].reverse()) {
    const repeat = error.count > 1 ? ` (×${error.count}, last ${error.lastTime})` : "";
    const message = error.message ? `: ${error.message}` : "";
    lines.push(`- ${error.time} ${error.region} ${error.name}${message}${repeat}`);
    if (error.components.length) lines.push(`  in ${error.components.join(" < ")}`);
  }
  return lines.join("\n");
}
