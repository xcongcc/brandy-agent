import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Where keyboard focus goes when the surface that holds it leaves: an answered
 * request, the plan card, or a closed panel. Without this, focus falls to
 * `body` and a keyboard user has to Tab from the start of the window.
 */

const COMPOSER = "[data-composer-stage] textarea";

/** The composer's text field, if it is rendered. */
export function composerField(): HTMLTextAreaElement | null {
  return document.querySelector<HTMLTextAreaElement>(COMPOSER);
}

/** Whether focus is nowhere: on `body` or no element. */
export function focusIsLost(): boolean {
  const active = document.activeElement;
  return !active || active === document.body;
}

export function focusComposerNow(): HTMLTextAreaElement | null {
  const el = composerField();
  if (!el) return null;
  el.focus();
  el.setSelectionRange(el.value.length, el.value.length);
  return el;
}

/**
 * Moves focus to the composer with the caret at the end, on the next frame:
 * after queued messages return to it and the queue row disappears, from the
 * plan card's Keep planning, after a fork, or on Esc in the interaction dock.
 */
export function focusComposer() {
  requestAnimationFrame(() => focusComposerNow());
}

/**
 * For `useFocusLeave`: unless something else took focus, focuses `target()`,
 * the composer with the caret at the end or any other element.
 */
export function returnFocusTo(target: () => HTMLElement | null) {
  if (!focusIsLost()) return;
  const el = target();
  if (el instanceof HTMLTextAreaElement && el === composerField()) focusComposerNow();
  else el?.focus();
}

// The composer, while it holds focus only because the dock moved it there and
// the user has neither typed nor moved focus since.
let handoff: { el: HTMLElement; release: () => void } | null = null;

function clearHandoff() {
  handoff?.release();
  handoff = null;
}

function markHandoff(el: HTMLElement) {
  clearHandoff();
  const onFocusIn = (e: FocusEvent) => {
    if (e.target !== el) clearHandoff();
  };
  el.addEventListener("input", clearHandoff);
  document.addEventListener("focusin", onFocusIn);
  handoff = {
    el,
    release: () => {
      el.removeEventListener("input", clearHandoff);
      document.removeEventListener("focusin", onFocusIn);
    },
  };
}

/**
 * For `useFocusLeave` on a request or the plan card: unless something else
 * took focus (the next request does when it mounts), focus goes to the
 * composer. The composer is remembered as handed off, so a request that
 * arrives before the user types or moves focus takes focus.
 */
export function returnFocusFromDock() {
  if (!focusIsLost()) return;
  const el = focusComposerNow();
  if (el) markHandoff(el);
}

/**
 * Whether a request that just appeared in the dock slot takes focus: when
 * focus is nowhere (`body`), already in the slot, or in the composer the dock
 * handed it to. Otherwise the user is busy elsewhere and focus stays.
 */
export function requestTakesFocus(slot: Element | null): boolean {
  const active = document.activeElement;
  if (!active || active === document.body) return true;
  if (slot?.contains(active)) return true;
  return handoff?.el === active;
}

/**
 * Calls `onLeave` one frame after the element left the document while focus
 * was inside it, or after focus inside it went nowhere (a pressed button
 * became disabled, for example) and stayed there. The frame lets whatever
 * replaces the element take focus first, and skips a remount that keeps the
 * element (StrictMode runs effects twice). Attach the returned ref.
 */
export function useFocusLeave<T extends HTMLElement>(onLeave: () => void): RefObject<T | null> {
  const ref = useRef<T>(null);
  const leave = useRef(onLeave);
  useLayoutEffect(() => {
    leave.current = onLeave;
  });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Focus left the element for no other element (relatedTarget null).
    let dropped = false;
    const onIn = () => {
      dropped = false;
    };
    const onOut = (e: FocusEvent) => {
      dropped = e.relatedTarget === null;
    };
    // A click elsewhere means the user moved on, even when it focuses nothing.
    const onPointer = (e: PointerEvent) => {
      if (!el.contains(e.target as Node)) dropped = false;
    };
    el.addEventListener("focusin", onIn);
    el.addEventListener("focusout", onOut);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      el.removeEventListener("focusin", onIn);
      el.removeEventListener("focusout", onOut);
      document.removeEventListener("pointerdown", onPointer, true);
      const active = document.activeElement;
      if (!(active && el.contains(active)) && !(dropped && focusIsLost())) return;
      requestAnimationFrame(() => {
        if (!el.isConnected) leave.current();
      });
    };
  }, []);
  return ref;
}
