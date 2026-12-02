import { isWindows } from "./platform";
import type { Workspace } from "./types";

// A whole Windows root: "C:", "C:\", "\\server\share\", "\\?\C:\",
// "\\?\UNC\server\share", or only separators. Either separator counts.
const windowsRoot =
  /^(?:[a-z]:|[\\/]{2}[?.][\\/](?:[a-z]:|unc[\\/][^\\/]+[\\/][^\\/]+)|[\\/]{2}[^\\/?.][^\\/]*[\\/][^\\/]+)?[\\/]*$/i;

/**
 * The last segment of a path, for display. On Windows both "\" and "/"
 * separate; elsewhere only "/" does, because a POSIX file name can contain
 * "\". A path that is only a root ("/", "C:\", "\\server\share") is returned
 * whole. Trailing separators are ignored.
 */
export function pathName(path: string): string {
  const windows = isWindows();
  if (windows ? windowsRoot.test(path) : /^\/*$/.test(path)) return path;
  const separator = windows ? /[\\/]+/ : /\/+/;
  const segments = path.split(separator).filter(Boolean);
  return segments.at(-1) ?? path;
}

/**
 * The project for a session directory: the first entry of `known` with that
 * path, or a new entry opened now.
 */
export function workspaceAt(path: string, known: readonly Workspace[] = []): Workspace {
  return (
    known.find((workspace) => workspace.path === path) ?? {
      path,
      lastOpened: new Date().toISOString(),
    }
  );
}
