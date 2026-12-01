import { toast } from "./toast";

// Saves for one setting run one at a time, keyed by its `committed` ref, so
// they finish in the order they were chosen.
const queues = new WeakMap<object, Promise<void>>();

/**
 * Shows `next` at once, then saves it after any earlier save of the same
 * setting. `committed` holds the last value known to be saved: a successful
 * save moves it to `next`, and a failed save puts it back on screen and shows
 * the error. The saved value comes back only when no later save of the same
 * setting is queued and the screen still shows `next`; otherwise the later
 * save or the newer value decides what stays on screen.
 */
export function saveOptimisticChoice<T>({
  committed,
  next,
  apply,
  save,
}: {
  committed: { current: T };
  next: T;
  apply: (update: (current: T) => T) => void;
  save: () => Promise<unknown>;
}): Promise<void> {
  apply(() => next);
  const run = (queues.get(committed) ?? Promise.resolve()).then(async () => {
    try {
      await save();
      committed.current = next;
    } catch (err) {
      if (queues.get(committed) === run) {
        const restore = committed.current;
        apply((current) => (current === next ? restore : current));
      }
      toast.error(err instanceof Error ? err.message : String(err));
    }
  });
  queues.set(committed, run);
  return run;
}
