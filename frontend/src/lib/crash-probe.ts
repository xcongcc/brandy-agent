import { installCrashProbe } from "./crash-switch";

/** The marker `scripts/check.sh` looks for in the build; it must not ship. */
const PROBE = "brandy-crash-probe";

/**
 * Development preview only: `?crash=<region>` makes that region throw while it
 * renders, so its error fallback can be checked in a browser. Regions: root,
 * message, tool, markdown, settings, approval, right-panel. A region with items
 * crashes only the first item it sees. Try again disarms the probe.
 */
export function startCrashProbe(search: string) {
  const target = new URLSearchParams(search).get("crash");
  if (!target) return;
  let armed = true;
  let item: string | undefined;
  installCrashProbe({
    check(region, key) {
      if (!armed || region !== target) return;
      if (key !== undefined) {
        item ??= key;
        if (item !== key) return;
      }
      throw new Error(`${PROBE}: ${region}`);
    },
    reset() {
      armed = false;
    },
  });
}
