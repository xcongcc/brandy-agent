import { useMemo, useRef, useState } from "react";

import type { Entry } from "../mygo";
import {
  applyMarks,
  createRowMarker,
  createTranscriptFolder,
  liveItem,
  type ChatItem,
  type LiveAssistant,
  type ToolRunView,
} from "./transcript";

const NO_RUNS: Record<string, ToolRunView> = {};

/**
 * The transcript rows of the active session. Settled history is folded
 * incrementally: a new entry or a tool event rebuilds only the rows it
 * affects, and a streaming delta replaces only the live tail. Deleted rows
 * fold into one row per run of them, and compacted rows are marked.
 */
export function useTranscriptItems(
  entries: Entry[] | undefined,
  runs: Record<string, ToolRunView> | undefined,
  live: LiveAssistant | null,
): ChatItem[] {
  const [folder] = useState(createTranscriptFolder);
  const [marker] = useState(createRowMarker);
  const [copies] = useState(() => new WeakMap<ChatItem, ChatItem>());
  const marked = useRef<ChatItem[]>([]);
  const folded = useMemo(() => {
    if (entries) return folder.fold(entries, runs ?? NO_RUNS);
    // No session: release the closed session's rows and indexes.
    folder.reset();
    return null;
  }, [folder, entries, runs]);
  const rows = useMemo(() => {
    const next =
      folded && entries ? applyMarks(folded.items, marker(entries), marked.current, copies) : [];
    marked.current = next;
    return next;
  }, [folded, entries, marker, copies]);
  return useMemo(() => {
    if (!folded) return [];
    const tail = liveItem(live, folded.results, runs, folded.approvals);
    return tail ? [...rows, tail] : rows;
  }, [folded, rows, live, runs]);
}
