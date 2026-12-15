import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * Display-side pacing for a streamed reply (#301). Text that arrives in large
 * chunks (some providers send one every few hundred milliseconds) is shown a
 * few characters per frame instead of all at once.
 *
 * The pace is the larger of two rates: a little above the recent arrival
 * rate, so a steady stream is shown at the speed it arrives and a backlog
 * left from its start drains, and the backlog spread over
 * `LAG_TIME_CONSTANT_MS`, so a burst drains like an exponential decay with
 * that time constant. This is not a cap on the lag: a character waits for the
 * text before it, so in a 60 fps simulation the oldest unshown character
 * waited at most 0.33 s with 150 or 1,200 characters every 300 ms, and
 * 0.53–0.55 s with 2,000–5,000 characters at once.
 */
export const LAG_TIME_CONSTANT_MS = 250;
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
  const pace = Math.max(rate * CATCH_UP, backlog / LAG_TIME_CONSTANT_MS);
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
  const wake = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    latest.current = text;
    wake.current?.();
  }, [text]);

  // One loop per streaming run. It samples every frame while text is pending
  // or arrived within the last `MAX_FRAME_MS`, so the arrival rate is
  // measured over real time, and stops once everything is shown and nothing
  // arrives: a run that pi left without an end (pi exited mid-reply) keeps no
  // frame loop. New text wakes it, and the rate decays over the idle time.
  useEffect(() => {
    if (!paced) return;
    const length = latest.current.length;
    let state: RevealState = { shown: length, seen: length, rate: 0 };
    let last = 0;
    let arrivedAt = -Infinity;
    let frame = 0;
    const tick = (now: number) => {
      frame = 0;
      const target = latest.current.length;
      const elapsed = last ? now - last : 16;
      if (target !== state.seen) arrivedAt = now;
      if (elapsed > MAX_FRAME_MS) {
        const idle = elapsed - MAX_FRAME_MS;
        state = { ...state, rate: state.rate * Math.exp(-idle / RATE_WINDOW_MS) };
      }
      state = stepReveal(state, target, elapsed);
      last = now;
      setShown(state.shown);
      if (state.shown < target || now - arrivedAt < MAX_FRAME_MS) {
        frame = requestAnimationFrame(tick);
      }
    };
    const start = () => {
      if (!frame) frame = requestAnimationFrame(tick);
    };
    wake.current = start;
    start();
    return () => {
      cancelAnimationFrame(frame);
      wake.current = null;
    };
  }, [paced]);

  if (!paced) return text;
  return text.slice(0, revealCut(text, Math.min(shown, text.length)));
}
