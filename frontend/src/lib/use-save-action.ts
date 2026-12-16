import { useCallback, useState } from "react";

import { toast } from "./toast";

/** The text of a thrown value, for an error toast. */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export type SaveRun = (
  action: () => Promise<void>,
  describe?: (err: unknown) => string,
) => Promise<void>;

/**
 * The save feedback shared by the settings forms. `busy` is true while a run is
 * in flight, and a run that throws shows the error in a toast (`describe` maps it
 * to the page's own words). The action shows its own success toast, so it can
 * order the toast after its other effects. Runs are not queued: like a single
 * flag, the first run to finish clears `busy`.
 */
export function useSaveAction(): { busy: boolean; run: SaveRun } {
  const [busy, setBusy] = useState(false);
  const run = useCallback<SaveRun>(async (action, describe = errorText) => {
    setBusy(true);
    try {
      await action();
    } catch (err) {
      toast.error(describe(err));
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, run };
}
