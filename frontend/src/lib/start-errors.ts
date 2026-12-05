import { t } from "./i18n";

/**
 * Known errors from starting or resuming a session, shown in the interface
 * language. Details supplied by pi or the system stay as they are; unknown
 * errors are returned unchanged.
 */
const START_ERRORS: [RegExp, (m: RegExpExecArray) => string][] = [
  [
    /^the previous pi process has not exited; try opening the session again$/,
    () => t("The previous pi process has not exited. Try opening the session again."),
  ],
  [
    /brandy's bridge is not available: (.+)\. Free disk space or fix the permissions of (.+), then start the chat again$/s,
    (m) =>
      t(
        "brandy's bridge is not available: {reason}. Free disk space or fix the permissions of {path}, then start the chat again.",
        { reason: m[1]!, path: m[2]! },
      ),
  ],
  [
    /brandy's bridge did not start in pi (\S+) \(bridge (\S+)\): (.+)\. Update pi to a supported version or start the chat again; Settings → Diagnostics shows the pi in use$/s,
    (m) =>
      t(
        "brandy's bridge did not start in pi {version} (bridge {bridge}): {reason}. Update pi to a supported version or start the chat again; Settings → Diagnostics shows the pi in use.",
        { version: m[1]!, bridge: m[2]!, reason: m[3]! },
      ),
  ],
  [
    /pi (\S+) lacks APIs brandy's bridge needs: (.+) \(bridge (\S+)\)\. Install a pi version brandy supports \((.+)\) and check it again in Settings$/s,
    (m) =>
      t(
        "pi {version} lacks APIs brandy's bridge needs: {apis} (bridge {bridge}). Install a pi version brandy supports ({range}) and check it again in Settings.",
        { version: m[1]!, apis: m[2]!, bridge: m[3]!, range: m[4]! },
      ),
  ],
];

export function localizeStartError(text: string): string {
  for (const [pattern, render] of START_ERRORS) {
    const match = pattern.exec(text);
    if (match) return text.slice(0, match.index) + render(match);
  }
  return text;
}
