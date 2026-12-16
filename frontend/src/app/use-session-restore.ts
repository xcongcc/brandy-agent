import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";

import { api, insideShell } from "../lib/api";
import { workspaceAt } from "../lib/paths";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import type { Bootstrap, Workspace } from "../lib/types";
import type { Summary } from "../mygo";
import { readOpenSessions, trackOpenSessions, useChat } from "../store/chat";

const LAST_SESSION = "brandy-agent:last-session";

/** How many session files the restore reads at once. */
export const RESTORE_READS = 4;

/** The development deep link in the page URL, read once when the App mounts. */
export interface SessionDeepLink {
  session: string;
  prompt: string;
}

export function readSessionDeepLink(): SessionDeepLink {
  const params = new URLSearchParams(window.location.search);
  return { session: params.get("session") ?? "", prompt: params.get("prompt") ?? "" };
}

/**
 * Development-only deep link: `mygo dev` can open a real session for QA with
 * `?session=<path>` and send `?prompt=`. The App reads the link once, before
 * this hook removes it from the URL, so the restore can see it too.
 */
export function useSessionDeepLink(
  boot: Bootstrap | null,
  setSelected: Dispatch<SetStateAction<Workspace | null>>,
  link: SessionDeepLink,
) {
  const handled = useRef(false);
  useEffect(() => {
    if (!boot || !insideShell || handled.current) return;
    const { session: path, prompt } = link;
    if (!path && !prompt) return;
    handled.current = true;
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
  }, [boot, link, setSelected]);
}

/**
 * Restores the open chats once per mount in the desktop shell (#32): the saved
 * chats that were open come back in the sidebar as dormant chats, which start
 * pi only when the user opens one, and the chat that was shown last starts
 * after its project's trust is settled. A file that no longer opens is dropped
 * with a notice, and a failed restore target is forgotten unless a newer
 * selection replaced it. If the user shows another chat before the last one
 * starts, or a development deep link (`?session=`) opens a chat, the last one
 * stays dormant. At most `RESTORE_READS` files are read at once.
 */
export function useRestoreOpenSessions(
  boot: Bootstrap | null,
  setSelected: Dispatch<SetStateAction<Workspace | null>>,
  ensureTrust: (ws: Workspace | null) => Promise<boolean>,
  refreshProjectSessions: () => Promise<unknown>,
  deepLinked: boolean,
) {
  const restored = useRef(false);
  useEffect(() => {
    if (!boot || !insideShell || restored.current) return;
    restored.current = true;
    let last = "";
    let open: string[] = [];
    try {
      last = localStorage.getItem(LAST_SESSION) ?? "";
      open = readOpenSessions();
    } catch {
      trackOpenSessions();
      return;
    }
    // A profile from before the open list recorded only the selected chat.
    const paths = last && !open.includes(last) ? [...open, last] : open;
    if (paths.length === 0) {
      trackOpenSessions();
      return;
    }
    void (async () => {
      const found = await readSummaries(paths);
      const chats = found.flatMap((summary) =>
        summary ? [{ path: summary.path, title: summary.title, cwd: summary.cwd }] : [],
      );
      useChat.getState().restoreDormant(chats);
      trackOpenSessions();
      const missing = found.filter((summary) => !summary).length;
      if (missing > 0) {
        toast.warning(
          missing === 1
            ? t("A chat that was open could not be reopened")
            : t("{count} chats that were open could not be reopened", { count: missing }),
          {
            description:
              missing === 1
                ? t("Its session file is missing or could not be read.")
                : t("Their session files are missing or could not be read."),
          },
        );
      }
      if (!last || deepLinked) return;
      const selected = found[paths.indexOf(last)];
      if (!selected) {
        forgetFailedTarget(last);
        return;
      }
      // The user showed another chat meanwhile; this one stays dormant.
      if (useChat.getState().activeKey !== null) return;
      const ws = workspaceAt(selected.cwd, boot.recents);
      setSelected(ws);
      if (!(await ensureTrust(ws))) return;
      if (useChat.getState().activeKey !== null) return;
      try {
        await useChat.getState().openSummary({
          path: selected.path,
          title: selected.title,
          cwd: selected.cwd,
        });
        void refreshProjectSessions();
      } catch {
        forgetFailedTarget(last);
      }
    })();
  }, [boot, deepLinked, ensureTrust, refreshProjectSessions, setSelected]);
}

/**
 * Reads the summary of each file, `RESTORE_READS` at a time, in the order
 * given; a file that is missing or unreadable gives null.
 */
async function readSummaries(paths: string[]): Promise<(Summary | null)[]> {
  const found: (Summary | null)[] = Array.from({ length: paths.length }, () => null);
  let next = 0;
  const worker = async () => {
    while (next < paths.length) {
      const index = next++;
      found[index] = await api.summarySession(paths[index]!).then(
        (summary) => (summary.path ? summary : null),
        () => null,
      );
    }
  };
  await Promise.all(Array.from({ length: Math.min(RESTORE_READS, paths.length) }, worker));
  return found;
}

/** Forgets a restore target that failed, unless a newer selection replaced it. */
function forgetFailedTarget(path: string) {
  try {
    if (localStorage.getItem(LAST_SESSION) === path) localStorage.removeItem(LAST_SESSION);
  } catch {
    // ignore
  }
}
