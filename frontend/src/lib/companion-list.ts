import { useCallback, useEffect, useRef, useState } from "react";

import type { Companion, List } from "../mygo";
import { api } from "./api";
import { toast } from "./toast";

/**
 * The companion list for cwd ("" for the user's own companions only). It
 * loads when enabled, when cwd or revision changes, and when the window
 * regains focus or becomes visible again, so a file written by hand shows up
 * without a file watch or polling. A failed load keeps the last list.
 */
export function useCompanionList(cwd: string, revision: number, enabled: boolean) {
  const [list, setList] = useState<List | null>(null);
  // Only the latest request may set the list.
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++request.current;
    try {
      const next = await api.listCompanions(cwd);
      if (id === request.current) setList(next);
    } catch (err) {
      if (id === request.current) toast.error(err instanceof Error ? err.message : String(err));
    }
  }, [cwd]);

  /** Shows a list that a Retry or Reset already returned. */
  const replace = useCallback((next: List) => {
    request.current++;
    setList(next);
  }, []);

  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh, revision]);

  useEffect(() => {
    if (!enabled) return;
    const onFocus = () => void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, refresh]);

  return { list, refresh, replace };
}

/** The UUID to start a chat with. A hand-written file gets one first. */
export async function companionIdFor(companion: Companion, cwd: string): Promise<string> {
  if (companion.id) return companion.id;
  return (await api.adoptCompanion(cwd, companion.scope, companion.file)).id;
}
