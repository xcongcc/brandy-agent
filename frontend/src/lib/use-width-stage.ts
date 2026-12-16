import { useCallback, useState } from "react";

/**
 * Keeps `stageOf(width)` for an element's `clientWidth`. Attach the returned
 * callback ref to the element.
 *
 * The interface size zooms the page. Viewport media queries ignore that zoom
 * in Chrome and WebKit, and WebKit container queries use the unzoomed width,
 * but `clientWidth` is zoomed CSS px in both engines (P-076). Size-dependent
 * layout therefore reads the element's own width here instead of using a
 * breakpoint.
 *
 * - `stageOf` must keep its identity between renders (a module-level or
 *   memoized function): its identity is a ref dependency, and a new one
 *   measures again.
 * - The stage must not change the observed element's width, or the stage
 *   could oscillate. Observe an element whose width comes from its parent.
 * - `remeasureKey` re-attaches the observer when it changes. Pass the
 *   interface size: WebKit may not report a zoom-only change to a
 *   ResizeObserver, and the new zoom is already applied when the ref attaches.
 * - React keeps an equal primitive stage, so a resize re-renders only when the
 *   stage changes.
 */
export function useWidthStage<E extends HTMLElement, S>(
  stageOf: (width: number) => S,
  initial: S,
  remeasureKey?: unknown,
): [ref: (el: E | null) => void | (() => void), stage: S] {
  const [stage, setStage] = useState<S>(initial);
  const ref = useCallback(
    (el: E | null) => {
      if (!el) return;
      const measure = () => setStage(stageOf(el.clientWidth));
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      return () => observer.disconnect();
    },
    // remeasureKey is intentionally a dependency: a new key gives a new ref,
    // which disconnects the old observer and measures again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stageOf, remeasureKey],
  );
  return [ref, stage];
}
