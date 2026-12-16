import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";

import { api, insideShell } from "../lib/api";
import { workspaceAt } from "../lib/paths";
import { toast } from "../lib/toast";
import type { Bootstrap, Workspace } from "../lib/types";
import { useChat } from "../store/chat";

const LAST_SESSION = "brandy-agent:last-session";

/**
 * Development-only deep link: `mygo dev` can open a real session for QA with
 * `?session=<path>` and send `?prompt=`.
 */
export function useSessionDeepLink(
  boot: Bootstrap | null,
  setSelected: Dispatch<SetStateAction<Workspace | null>>,
) {
  useEffect(() => {
    if (!boot || !insideShell) return;
    const params = new URLSearchParams(window.location.search);
    const path = params.get("session");
    const prompt = params.get("prompt");
    if (!path && !prompt) return;
    history.replaceState(null, "", window.location.pathname);
    if (!path) return;
    void (async () => {
      const summary = await api.summarySession(path);
      if (!summary.path) return;
      setSelected(workspaceAt(summary.cwd, boot.recents));
      await useChat.getState().openSummary({
        path: summary.path,
        title: summary.title,
        cwd: summary.cwd,
      });
      if (prompt) {
        const key = useChat.getState().activeKey;
        if (key) await useChat.getState().send(key, prompt);
      }
    })().catch((err) => toast.error(err instanceof Error ? err.message : String(err)));
  }, [boot, setSelected]);
}

/**
 * Reopens the session that was shown last, once per mount in the desktop
 * shell, after its project's trust is settled. A file that no longer opens
 * is forgotten.
 */
export function useRestoreLastSession(
  boot: Bootstrap | null,
  setSelected: Dispatch<SetStateAction<Workspace | null>>,
  ensureTrust: (ws: Workspace | null) => Promise<boolean>,
  refreshProjectSessions: () => Promise<unknown>,
) {
  const restoredLast = useRef(false);
  useEffect(() => {
    if (!boot || !insideShell || restoredLast.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("session")) return;
    restoredLast.current = true;
    let last = "";
    try {
      last = localStorage.getItem(LAST_SESSION) ?? "";
    } catch {
      return;
    }
    if (!last) return;
    void (async () => {
      try {
        const summary = await api.summarySession(last);
        if (!summary.path) return;
        const ws = workspaceAt(summary.cwd, boot.recents);
        setSelected(ws);
        if (!(await ensureTrust(ws))) return;
        await useChat.getState().openSummary({
          path: summary.path,
          title: summary.title,
          cwd: summary.cwd,
        });
        void refreshProjectSessions();
      } catch {
        try {
          if (localStorage.getItem(LAST_SESSION) === last) {
            localStorage.removeItem(LAST_SESSION);
          }
        } catch {
          // ignore
        }
      }
    })();
  }, [boot, ensureTrust, refreshProjectSessions, setSelected]);
}
