import type { Bootstrap } from "./types";

/** A problem with brandy's own settings file that the user should know about. */
export type SettingsNotice =
  | { kind: "damaged"; backup: string }
  | { kind: "unreadable"; path: string };

/**
 * Returns a function that lists the settings notices a bootstrap has not
 * announced yet in this page session. A damaged file is announced once per
 * backup, so a backup made later (after a save found the file damaged) is
 * announced on the next bootstrap. An unreadable file is announced once.
 */
export function settingsNotices(): (
  boot: Pick<Bootstrap, "settingsPath" | "settingsRecovery" | "settingsLoadError">,
) => SettingsNotice[] {
  const shown = new Set<string>();
  return (boot) => {
    const out: SettingsNotice[] = [];
    const backup = boot.settingsRecovery?.backup;
    if (backup && !shown.has(`damaged:${backup}`)) {
      shown.add(`damaged:${backup}`);
      out.push({ kind: "damaged", backup });
    }
    if (boot.settingsLoadError && !shown.has("unreadable")) {
      shown.add("unreadable");
      out.push({ kind: "unreadable", path: boot.settingsPath });
    }
    return out;
  };
}
