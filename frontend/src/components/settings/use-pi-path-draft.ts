import { useEffect, useRef, useState } from "react";

/**
 * The pi executable field. It starts from `knownPath` each time the dialog
 * opens. While the user has not edited it, a later `knownPath` (a discovery
 * result) replaces it; `saved` marks a saved value as unedited, so clearing the
 * path shows the detected pi again after the reload.
 */
export function usePiPathDraft(open: boolean, knownPath: string) {
  const [path, setPath] = useState(knownPath);
  // The value last copied into the field. While the field still holds it, the
  // user has not edited it, so a later discovery result may replace it.
  const syncedPath = useRef(knownPath);

  useEffect(() => {
    if (open) {
      syncedPath.current = knownPath;
      setPath(knownPath);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const previous = syncedPath.current;
    syncedPath.current = knownPath;
    setPath((current) => (current === previous ? knownPath : current));
  }, [open, knownPath]);

  const saved = (value: string) => {
    syncedPath.current = value;
  };
  return { path, setPath, saved };
}
