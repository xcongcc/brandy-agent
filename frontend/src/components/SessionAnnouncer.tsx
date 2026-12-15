import { useEffect, useRef } from "react";

import { compactionReasonText } from "../lib/compaction-notices";
import { t } from "../lib/i18n";
import type { ExtensionDialog } from "../lib/pi-types";
import { requestAnnouncement } from "./DialogDock";

type Props = {
  /** The active session; changes of the other fields across a switch are not announced. */
  sessionKey: string | null;
  /** The request the dock shows. */
  request: ExtensionDialog | undefined;
  /** The plan candidate the plan card offers. */
  plan: string | null;
  streaming: boolean;
  /** The session reports an error or its pi stopped. */
  failed: boolean;
  /** pi is compacting the context. */
  compacting?: boolean;
  /** pi's compaction_start reason, read with the start of a compaction. */
  compactionReason?: string;
  /** A message the user asked for, such as where a reply jump landed; a new object each time. */
  notice?: { text: string } | null;
};

/**
 * The one polite status region for the active session. It stays mounted in the
 * dock slot, so screen readers already watch it, and announces a transition:
 * a new request, a plan that is ready, the start of a compaction with its
 * reason, the end of a run (`streaming` going
 * from true to false in the same session), or a `notice`, such as where a
 * reply jump landed. Opening or switching chats
 * announces nothing, and streaming text is never announced.
 *
 * Each announcement clears the region and sets the text on the next frame, so
 * a repeated message is read again; messages in the same frame are joined, so
 * none overwrites another.
 */
export function SessionAnnouncer({
  sessionKey,
  request,
  plan,
  streaming,
  failed,
  compacting = false,
  compactionReason,
  notice = null,
}: Props) {
  const region = useRef<HTMLSpanElement>(null);
  const queue = useRef<string[]>([]);
  const frame = useRef(0);
  const last = useRef({ sessionKey, requestId: request?.id, plan, streaming, compacting, notice });

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  useEffect(() => {
    const prev = last.current;
    last.current = { sessionKey, requestId: request?.id, plan, streaming, compacting, notice };
    if (prev.sessionKey !== sessionKey) return;
    const messages: string[] = [];
    if (compacting && !prev.compacting) {
      // Each reason's text already says that pi is compacting.
      messages.push(compactionReasonText(compactionReason) || t("Compacting context"));
    }
    if (prev.streaming && !streaming)
      messages.push(failed ? t("Run failed") : t("Response finished"));
    if (plan && plan !== prev.plan) messages.push(t("Plan ready"));
    if (request && request.id !== prev.requestId) messages.push(requestAnnouncement(request));
    if (notice && notice !== prev.notice) messages.push(notice.text);
    const el = region.current;
    if (!messages.length || !el) return;
    queue.current.push(...messages);
    if (frame.current) return;
    el.textContent = "";
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      el.textContent = queue.current.join(" ");
      queue.current = [];
    });
  }, [sessionKey, request, plan, streaming, failed, compacting, compactionReason, notice]);

  return <span ref={region} role="status" className="sr-only" data-session-announcer />;
}
