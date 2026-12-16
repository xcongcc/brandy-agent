import { useRef, useState, type RefObject } from "react";

/**
 * The item a removal confirmation asks about, and where focus goes when it
 * closes: back to the button that opened it while that button is still in the
 * page and enabled, otherwise to the section heading.
 */
export function useRemoval<T>(section: RefObject<HTMLElement | null>) {
  const [target, setTarget] = useState<T | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  return {
    target,
    ask: (next: T, trigger: HTMLElement) => {
      opener.current = trigger;
      setTarget(next);
    },
    clear: () => setTarget(null),
    finalFocus: () => removalFocus(opener.current, section.current),
  };
}

export function removalFocus(opener: HTMLElement | null, fallback: HTMLElement | null) {
  return opener?.isConnected && !opener.matches(":disabled") ? opener : fallback;
}
