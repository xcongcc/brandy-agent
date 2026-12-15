import { Undo2 } from "lucide-react";
import { useEffect, useState } from "react";

import { compactionReasonText } from "../lib/compaction-notices";
import { t } from "../lib/i18n";
import type { ChatSession } from "../store/chat";
import { Button } from "./ui/button";
import { StatusPill } from "./ui/status-pill";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

type Props = {
  queues: ChatSession["queues"];
  retry?: ChatSession["retry"];
  /** Stop retrying was sent; pi has not ended the retry yet. */
  cancelling?: boolean;
  /** pi is compacting the context. */
  compacting?: boolean;
  /** pi's compaction_start reason. */
  compactionReason?: string;
  onEdit: () => void;
  onStopRetry: () => void;
};

/**
 * The messages pi has queued while it streams, its automatic retry, and a
 * compaction in progress with its reason, shown above the composer. A sent
 * message leaves the queue and appears in the transcript, so there is no
 * separate "sent" state.
 */
export function QueuedMessages({
  queues,
  retry,
  cancelling,
  compacting,
  compactionReason,
  onEdit,
  onStopRetry,
}: Props) {
  const items = [
    ...queues.steering.map((text) => ({ text, label: t("Queued") })),
    ...queues.followUp.map((text) => ({ text, label: t("After this run") })),
  ];
  if (items.length === 0 && !retry && !compacting) return null;

  return (
    <div className="mx-auto w-full max-w-chat px-5 pb-1">
      <div className="flex flex-col gap-1 rounded-lg border border-border bg-surface/70 px-2.5 py-1.5">
        {compacting ? (
          <div className="flex min-w-0 items-center gap-2">
            <span role="status" className="flex min-w-0 items-center gap-2">
              <StatusPill tone="brand" className="h-5">
                {t("Compacting context")}
              </StatusPill>
              <span data-compaction-reason className="min-w-0 truncate text-micro text-subtle">
                {compactionReasonText(compactionReason)}
              </span>
            </span>
          </div>
        ) : null}
        {retry ? (
          <RetryRow retry={retry} cancelling={cancelling} onStopRetry={onStopRetry} />
        ) : null}
        {items.length > 0 ? (
          <div className="flex min-w-0 items-start gap-2">
            {/* Tailwind's list-style: none drops the list role in WebKit, so it is restated. */}
            <ul
              role="list"
              aria-label={t("Queued messages")}
              className="flex min-w-0 flex-1 flex-col gap-1"
            >
              {items.map((item, index) => (
                <li key={index} className="flex min-w-0 items-center gap-2">
                  <StatusPill tone="neutral" dot={false} className="h-5">
                    {item.label}
                  </StatusPill>
                  <Tooltip>
                    <TooltipTrigger
                      data-queued-message
                      className="min-w-0 flex-1 truncate rounded-sm text-left text-label text-subtle"
                    >
                      {item.text}
                    </TooltipTrigger>
                    <TooltipContent>
                      <span className="block whitespace-pre-wrap break-words">{item.text}</span>
                    </TooltipContent>
                  </Tooltip>
                </li>
              ))}
            </ul>
            <Button variant="ghost" size="xs" onClick={onEdit} className="shrink-0">
              <Undo2 />
              {t("Edit queued messages")}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function RetryRow({
  retry,
  cancelling,
  onStopRetry,
}: {
  retry: NonNullable<ChatSession["retry"]>;
  cancelling?: boolean;
  onStopRetry: () => void;
}) {
  const seconds = useSecondsUntil(retry.retryAt);
  return (
    <div className="flex min-w-0 items-center gap-2">
      {/* Only the attempt is announced; the countdown would repeat every second. */}
      <span role="status" className="shrink-0">
        <StatusPill tone="warning" className="h-5">
          {t("Retrying {attempt} of {max}", { attempt: retry.attempt, max: retry.maxAttempts })}
        </StatusPill>
      </span>
      <span data-retry-countdown className="shrink-0 text-micro tabular-nums text-subtle">
        {seconds > 0 ? t("Next try in {seconds}s", { seconds }) : t("Trying again…")}
      </span>
      {retry.message ? (
        <Tooltip>
          <TooltipTrigger className="min-w-0 flex-1 truncate rounded-sm text-left text-micro text-faint">
            {retry.message}
          </TooltipTrigger>
          <TooltipContent>
            <span className="block whitespace-pre-wrap break-words">{retry.message}</span>
          </TooltipContent>
        </Tooltip>
      ) : (
        <span className="flex-1" />
      )}
      {/* pi can cancel only the wait; a running attempt ignores abort_retry. */}
      {seconds > 0 ? (
        <Button
          variant="ghost"
          size="xs"
          onClick={onStopRetry}
          disabled={cancelling}
          className="shrink-0"
        >
          {t("Stop retrying")}
        </Button>
      ) : null}
    </div>
  );
}

function secondsUntil(at: number): number {
  return Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

/** Whole seconds until `at`, updated each second until it reaches zero. */
function useSecondsUntil(at: number): number {
  const [seconds, setSeconds] = useState(() => secondsUntil(at));
  useEffect(() => {
    setSeconds(secondsUntil(at));
    if (secondsUntil(at) === 0) return;
    const timer = setInterval(() => {
      const next = secondsUntil(at);
      setSeconds(next);
      if (next === 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [at]);
  return seconds;
}
