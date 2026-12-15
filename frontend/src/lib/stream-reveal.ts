import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * Display-side pacing for a streamed reply (#301). Text that arrives in large
 * chunks (some providers send one every few hundred milliseconds) is shown a
 * few characters per frame instead of all at once, and the shown text never
 * falls further behind than about `MAX_LAG_MS`.
 *
 * The pace is the larger of two rates: a little above the recent arrival
 * rate, so a steady stream is shown at the speed it arrives and a backlog
 * left from its start drains, and the backlog spread over `MAX_LAG_MS`, so a
 * burst is caught up quickly.
 */
export const MAX_LAG_MS = 250;
/** How quickly the arrival-rate estimate follows a change, in ms. */
const RATE_WINDOW_MS = 400;
/** How much faster than the arrival rate the reveal runs. */
const CATCH_UP = 1.2;
/** A frame gap longer than this (a hidden tab, a stall) is not paced. */
const MAX_FRAME_MS = 100;

export type RevealState = {
  /** Characters shown. */
  shown: number;
  /** Characters available when the previous frame ran. */
  seen: number;
  /** Estimated arrival rate in characters per ms. */
  rate: number;
};

/**
 * The next state after `dt` ms, with `target` characters available. Pure, so
 * the pacing is tested without timers.
 */
export function stepReveal(state: RevealState, target: number, dt: number): RevealState {
  if (target <= state.shown) return { shown: target, seen: target, rate: state.rate };
  const elapsed = Math.min(Math.max(dt, 1), MAX_FRAME_MS);
  const arrived = Math.max(0, target - state.seen);
  const blend = 1 - Math.exp(-elapsed / RATE_WINDOW_MS);
  const rate = state.rate + (arrived / elapsed - state.rate) * blend;
  const backlog = target - state.shown;
  const pace = Math.max(rate * CATCH_UP, backlog / MAX_LAG_MS);
  const step = Math.max(1, Math.round(pace * elapsed));
  return { shown: Math.min(target, state.shown + step), seen: target, rate };
}

/** A cut that does not split a surrogate pair. */
export function revealCut(text: string, length: number): number {
  if (length <= 0 || length >= text.length) return Math.max(0, Math.min(length, text.length));
  const code = text.charCodeAt(length);
  return code >= 0xdc00 && code <= 0xdfff ? length + 1 : length;
}

function reducedMotion(): boolean {
  return typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

/**
 * The part of `text` to show. While `streaming`, new text is revealed at most
 * once per animation frame at the pace of `stepReveal`; otherwise, and with
 * reduced motion, the whole text is shown at once. Text present when the
 * component mounts is shown at once, so a reply is never replayed.
 */
export function useStreamReveal(text: string, streaming: boolean): string {
  const paced = streaming && !reducedMotion();
  const [shown, setShown] = useState(text.length);
  const latest = useRef(text);

  useLayoutEffect(() => {
    latest.current = text;
  }, [text]);

  // One loop per streaming run. It samples every frame, also while nothing
  // is pending, so the arrival rate is measured over real time; a frame with
  // nothing new to show renders nothing.
  useEffect(() => {
    if (!paced) return;
    const length = latest.current.length;
    let state: RevealState = { shown: length, seen: length, rate: 0 };
    let last = 0;
    let frame = requestAnimationFrame(function tick(now) {
      state = stepReveal(state, latest.current.length, last ? now - last : 16);
      last = now;
      setShown(state.shown);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [paced]);

  if (!paced) return text;
  return text.slice(0, revealCut(text, Math.min(shown, text.length)));
}
