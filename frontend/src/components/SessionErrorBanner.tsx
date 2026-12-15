import { AlertCircle, Minimize2 } from "lucide-react";

import { compactionNotice } from "../lib/compaction-notices";
import { t } from "../lib/i18n";
import { localizeStartError } from "../lib/start-errors";
import type { ErrorSource } from "../store/session-reducer";
import { Button } from "./ui/button";

type Props = {
  error: string;
  source?: ErrorSource;
  /** pi is compacting or running, so Compact context waits. */
  busy: boolean;
  onCompact: () => void;
  onDismiss: () => void;
  onClose: () => void;
};

/**
 * The session's error above the transcript. An error from a reply or a
 * compaction keeps the chat usable: it offers Compact context where that can
 * help, since a context overflow pi does not recognise looks like any other
 * reply error, and Dismiss. Other errors, such as a failed start, offer
 * Close.
 */
export function SessionErrorBanner({ error, source, busy, onCompact, onDismiss, onClose }: Props) {
  const notice =
    source === "overflow" || source === "compaction"
      ? compactionNotice(error)
      : { text: source ? error : localizeStartError(error), compactAgain: source === "reply" };
  return (
    <div
      data-session-error
      className="flex items-start gap-2 border-b border-danger/20 bg-danger/5 px-4 py-2 text-label leading-4 text-danger"
    >
      <AlertCircle size={13} className="mt-0.5 shrink-0" />
      <span className="min-w-0 flex-1 whitespace-pre-wrap">{notice.text}</span>
      {source ? (
        <>
          {notice.compactAgain ? (
            <Button
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={onCompact}
              className="shrink-0"
            >
              <Minimize2 aria-hidden />
              {t("Compact context")}
            </Button>
          ) : null}
          <Button variant="ghost" size="xs" onClick={onDismiss} className="shrink-0">
            {t("Dismiss")}
          </Button>
        </>
      ) : (
        <Button variant="destructive" size="xs" onClick={onClose} className="shrink-0">
          {t("Close")}
        </Button>
      )}
    </div>
  );
}
