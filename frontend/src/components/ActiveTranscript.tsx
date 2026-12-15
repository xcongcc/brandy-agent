import { useEffect, useSyncExternalStore, type ReactNode } from "react";

import { readAloud } from "../lib/read-aloud";
import type { ChatItem } from "../lib/transcript";
import { runMessages } from "../lib/transcript-search";
import { useTranscriptItems } from "../lib/use-transcript-items";
import { useLive, type SessionShell } from "../store/session-shell";

/**
 * The rows of the shown session, and what follows them as they stream. This
 * is the only place above the transcript that subscribes to the streaming
 * message, so a delta renders this subtree and not the App around it (#301).
 *
 * `children` renders the transcript for the rows; `empty` is shown while the
 * session has nothing to show yet.
 */
export function ActiveTranscript({
  session,
  empty,
  children,
}: {
  session: SessionShell;
  empty: ReactNode;
  children: (items: ChatItem[]) => ReactNode;
}) {
  const live = useLive(session.key);
  // Settled history folds only the rows an entry or tool run changes; a
  // streaming delta replaces only the live tail.
  const items = useTranscriptItems(session.entries, session.runs, live);

  // Reading without a click follows the stored text, not what is drawn yet,
  // so the smoothed reveal of a reply does not delay it.
  const reading = useSyncExternalStore(readAloud.subscribe, readAloud.snapshot);
  const key = session.key;
  const running = session.streaming;
  const liveStarted = live?.startedAt;
  useEffect(() => {
    if (!reading.auto) return;
    const run = runMessages(items, liveStarted);
    readAloud.follow(key, run.messages, running, run.stopped);
  }, [key, reading.auto, items, liveStarted, running]);

  const shown =
    items.length > 0 ||
    session.streaming ||
    session.status === "loading" ||
    session.earlier ||
    session.error;
  return shown ? children(items) : empty;
}
