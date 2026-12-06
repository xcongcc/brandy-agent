import { useCallback, useLayoutEffect, useRef } from "react";
import { composerField, focusComposerNow, returnFocusTo } from "../lib/focus-return";
import { useChat } from "../store/chat";

// An explicit selection owns at most one focus handoff. The store publishes
// the provisional selection synchronously and replaces its key on adoption.
export function useSessionFocus() {
  const intent = useRef<{ key: string | null; selecting: boolean; selected: boolean } | null>(null);
  const restoring = useRef(false);
  const frame = useRef<number | null>(null);
  const cancel = useCallback(() => {
    intent.current = null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);
  const schedule = useCallback(() => {
    if (!intent.current?.selected || frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const request = intent.current;
      const chat = useChat.getState();
      const session = request?.key ? chat.sessions[request.key] : undefined;
      if (!session || chat.activeKey !== request?.key) return cancel();
      if (session.status === "loading") return;
      if (
        session.status !== "ready" ||
        document.activeElement?.closest("[data-dock-slot]") ||
        document.querySelector(
          '[data-slot="dialog-popup"], [role="dialog"][aria-modal="true"], [role="menu"]',
        )
      )
        return cancel();
      const field = composerField();
      if (!field || field.disabled) return;
      cancel();
      focusComposerNow();
    });
  }, [cancel]);
  const begin = useCallback(() => {
    cancel();
    const request = { key: useChat.getState().activeKey, selecting: false, selected: false };
    intent.current = request;
    return {
      select: (action: () => unknown) => {
        request.selecting = true;
        const result = action();
        request.selecting = false;
        if (intent.current === request) {
          request.key = useChat.getState().activeKey;
          request.selected = true;
          schedule();
        }
        return result;
      },
      cancel: () => {
        if (intent.current === request) cancel();
      },
    };
  }, [cancel, schedule]);
  const restoreOverlay = useCallback((target: () => HTMLElement | null) => {
    // A disappearing overlay needs a tab stop even while pi starts. This
    // automatic return is not a new user focus choice.
    restoring.current = true;
    try {
      returnFocusTo(target);
    } finally {
      restoring.current = false;
    }
  }, []);

  useLayoutEffect(() => {
    const off = useChat.subscribe((next, prev) => {
      const request = intent.current;
      if (!request || request.selecting || next.activeKey === request.key) return;
      const old = request.key ? prev.sessions[request.key] : undefined;
      const adopted = next.activeKey && next.sessions[next.activeKey];
      // A close selects an already existing row; adoption inserts a new key.
      if (
        request.selected &&
        old?.status === "loading" &&
        !next.sessions[old.key] &&
        adopted &&
        !prev.sessions[adopted.key] &&
        adopted.status === "ready" &&
        adopted.cwd === old.cwd &&
        (!old.path || adopted.path === old.path)
      ) {
        request.key = adopted.key;
      } else cancel();
    });
    const focusChanged = () => {
      if (!restoring.current) cancel();
    };
    document.addEventListener("focusin", focusChanged);
    document.addEventListener("pointerdown", cancel, true);
    window.addEventListener("blur", cancel);
    return () => {
      off();
      document.removeEventListener("focusin", focusChanged);
      document.removeEventListener("pointerdown", cancel, true);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, [cancel]);

  useLayoutEffect(schedule);
  return { begin, restoreOverlay };
}
