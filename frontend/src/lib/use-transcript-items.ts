import { useMemo, useState } from "react";

import type { Entry } from "../mygo";
import {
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
 * affects, and a streaming delta replaces only the live tail.
 */
export function useTranscriptItems(
  entries: Entry[] | undefined,
  runs: Record<string, ToolRunView> | undefined,
  live: LiveAssistant | null,
): ChatItem[] {
  const [folder] = useState(createTranscriptFolder);
  const folded = useMemo(() => {
    if (entries) return folder.fold(entries, runs ?? NO_RUNS);
    // No session: release the closed session's rows and indexes.
    folder.reset();
    return null;
  }, [folder, entries, runs]);
  return useMemo(() => {
    if (!folded) return [];
    const tail = liveItem(live, folded.results, runs, folded.approvals);
    return tail ? [...folded.items, tail] : folded.items;
  }, [folded, live, runs]);
}
