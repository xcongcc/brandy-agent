import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { Summary } from "../mygo";
import { api } from "./api";
import type { Workspace } from "./types";

const RECENT_LIMIT = 20;

/**
 * Recent sessions for every recent project and the selected one. A single
 * effect refreshes them when the projects, the selection, or the set of open
 * session files changes, so a project switch costs one `listSessions` per
 * workspace. A slower earlier response never replaces a newer one.
 */
export function useProjectSessions(
  recents: Workspace[] | undefined,
  selectedPath: string | undefined,
  openSessionPaths: string,
) {
  const [projectSessions, setProjectSessions] = useState<Record<string, Summary[]>>({});
  const sessionRequest = useRef(0);

  const inputs = useRef({ recents, selectedPath });
  // Async callers may retain the refresh callback across project changes.
  // Publish only committed inputs, before passive effects run.
  useLayoutEffect(() => {
    inputs.current = { recents, selectedPath };
  }, [recents, selectedPath]);

  const refreshProjectSessions = useCallback(async () => {
    const request = ++sessionRequest.current;
    const { recents, selectedPath } = inputs.current;
    const paths = new Set((recents ?? []).map((project) => project.path));
    if (selectedPath) paths.add(selectedPath);
    if (paths.size === 0) {
      setProjectSessions({});
      return;
    }
    const entries = await Promise.all(
      [...paths].map(async (path) => {
        try {
          return [path, await api.listSessions(path, RECENT_LIMIT)] as const;
        } catch {
          return [path, []] as const;
        }
      }),
    );
    if (request === sessionRequest.current) setProjectSessions(Object.fromEntries(entries));
  }, []);

  // `openSessionPaths` is a dependency only: opening or closing a session file
  // changes the lists, and the refresh reads the files from pi.
  useEffect(() => {
    void refreshProjectSessions();
  }, [refreshProjectSessions, recents, selectedPath, openSessionPaths]);

  return { projectSessions, refreshProjectSessions };
}
