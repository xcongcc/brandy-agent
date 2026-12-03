import { useLayoutEffect, type ReactNode } from "react";

import { useFocusLeave } from "../lib/focus-return";

/**
 * A layout-neutral wrapper (`display: contents`) that calls `onLeave` when it
 * unmounts while it holds focus, and focuses `initialFocus()` when it mounts,
 * if given.
 */
export function FocusReturn({
  onLeave,
  initialFocus,
  children,
}: {
  onLeave: () => void;
  initialFocus?: (root: HTMLElement) => HTMLElement | null;
  children: ReactNode;
}) {
  const ref = useFocusLeave<HTMLDivElement>(onLeave);
  useLayoutEffect(() => {
    if (ref.current && initialFocus) initialFocus(ref.current)?.focus();
    // Only on mount: the element opens once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div ref={ref} className="contents">
      {children}
    </div>
  );
}
