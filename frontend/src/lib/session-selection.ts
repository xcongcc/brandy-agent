/** Keep selected chat paths that are still visible. */
export function pruneSelection(
  selected: Set<string>,
  paths: Array<string | undefined>,
): Set<string> {
  const visible = new Set(paths.filter((path): path is string => Boolean(path)));
  const next = new Set([...selected].filter((path) => visible.has(path)));
  return next.size === selected.size ? selected : next;
}

/**
 * The chat to show for a workspace: the active chat when it already belongs
 * to that workspace, otherwise its first open chat whose pi has started, or
 * null for a blank chat. A dormant chat starts only when it is opened itself.
 */
export function workspaceChatKey(
  sessions: Record<string, { key: string; cwd: string; status?: string }>,
  activeKey: string | null,
  path: string,
): string | null {
  if (activeKey && sessions[activeKey]?.cwd === path) return activeKey;
  return (
    Object.values(sessions).find((session) => session.cwd === path && session.status !== "dormant")
      ?.key ?? null
  );
}
