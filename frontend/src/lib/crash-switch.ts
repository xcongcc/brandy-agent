/**
 * Hook points for the browser preview's crash probe (`lib/crash-probe.ts`).
 *
 * The probe is installed only in the development preview outside the shell; in
 * the desktop app and in production builds both calls do nothing.
 */

type Probe = {
  /** Throws when the preview asked to crash this region (and this item). */
  check: (region: string, item?: string) => void;
  /** Disarms the probe after the user pressed Try again. */
  reset: () => void;
};

let probe: Probe | null = null;

export function installCrashProbe(next: Probe | null) {
  probe = next;
}

export function crashCheck(region: string, item?: string) {
  probe?.check(region, item);
}

export function crashReset() {
  probe?.reset();
}
