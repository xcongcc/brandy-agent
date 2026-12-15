import {
  Brain,
  CircleAlert,
  CircleDollarSign,
  CircleSlash,
  Copy,
  Cpu,
  Hash,
  Loader2,
  Square,
  Timer,
  Volume2,
} from "lucide-react";
import { lazy, Suspense, useMemo, useState, useSyncExternalStore } from "react";

import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Message, MessageContent, MessageFooter } from "@/components/ui/message";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import { copyText } from "../lib/clipboard";
import { crashCheck } from "../lib/crash-switch";
import { messageTime } from "../lib/format";
import { readAloud } from "../lib/read-aloud";
import type { ChatItem, ToolBlock } from "../lib/transcript";
import { answerMarkdown, foldsSteps as foldsToolSteps } from "../lib/transcript-search";
import { getLocale, t } from "../lib/i18n";
import { ContextEditMark } from "./ContextEditMark";
import { DeleteMessageButton, type DeleteRequest } from "./DeletedMessages";
import { ErrorBoundary, InlineErrorFallback } from "./ErrorBoundary";
import { ToolCard } from "./ToolCard";

const Markdown = lazy(() => import("./Markdown").then((m) => ({ default: m.Markdown })));

type AssistantItem = Extract<ChatItem, { kind: "assistant" }>;

/** A tool card behind its own error boundary; the rest of the message keeps rendering. */
export function ToolCardBoundary({ tool, stopped }: { tool: ToolBlock; stopped?: boolean }) {
  return (
    <ErrorBoundary
      region="tool-card"
      resetKeys={[tool]}
      fallback={({ reset, repeated }) => (
        <InlineErrorFallback
          message={t("Could not display the {tool} tool call", { tool: tool.name })}
          reset={reset}
          repeated={repeated}
        />
      )}
    >
      <ToolCard tool={tool} stopped={stopped} />
    </ErrorBoundary>
  );
}

function PlainText({ text }: { text: string }) {
  return <div className="whitespace-pre-wrap text-body leading-7 text-fg">{text}</div>;
}

export function AssistantMessage({
  item,
  onDelete,
}: {
  item: AssistantItem;
  /** Asks to delete this reply; absent for a live reply or while a run is active. */
  onDelete?: (request: DeleteRequest) => void;
}) {
  crashCheck("message", item.id);
  // Text in a message that also calls tools is a preamble, not the answer.
  // Fold it into that segment's thinking row so the final output stands alone.
  const foldsSteps = foldsToolSteps(item.blocks);
  const text = item.blocks
    .filter((block) => block.kind === "text")
    .map((block) => block.text)
    .join("\n\n");
  const stepText = foldsSteps ? text : "";
  // Copy takes the Markdown source of the answer. A folded message shows no
  // answer, and a live one is still changing, so neither offers it.
  const markdown = answerMarkdown(item);
  const canCopy = markdown.trim() !== "";
  // Read aloud takes the same answer, and only when something in it can be read.
  const reading = useSyncExternalStore(readAloud.subscribe, readAloud.snapshot);
  const canRead = useMemo(
    () => reading.available && canCopy && readAloud.readable(markdown),
    [reading.available, canCopy, markdown],
  );
  const readPhase = reading.id === item.id ? reading.phase : "idle";
  // A call still without a result in a stopped or failed message never runs again.
  const stopped = item.stopReason === "aborted" || item.stopReason === "error";
  const thinkingIndex = item.blocks.findIndex((block) => block.kind === "thinking" && block.text);
  const time = messageTime(item.timestamp);
  const stopLabel =
    item.stopReason === "aborted"
      ? t("Stopped by you")
      : item.stopReason === "length"
        ? t("Stopped at the token limit")
        : "";
  return (
    <Message label={time ? t("pi, {time}", { time }) : t("pi")} className="py-3">
      <MessageContent className="gap-1">
        {item.blocks.map((block, i) => {
          if (block.kind === "text") {
            if (foldsSteps) return null;
            // Find in chat locates its matches inside this element.
            return (
              <div key={i} data-find-text>
                <ErrorBoundary
                  region="markdown"
                  resetKeys={[block.text]}
                  // Formatting is optional: show the text as it is.
                  fallback={() => (
                    <div>
                      <PlainText text={block.text} />
                      <p className="text-micro text-faint">
                        {t("Formatting failed; showing plain text.")}
                      </p>
                    </div>
                  )}
                >
                  <Suspense fallback={<PlainText text={block.text} />}>
                    <Markdown
                      text={block.text}
                      streaming={item.live && i === item.blocks.length - 1}
                      locale={getLocale()}
                    />
                  </Suspense>
                </ErrorBoundary>
              </div>
            );
          }
          if (block.kind === "thinking") {
            return (
              <ThinkingBlock
                key={i}
                text={block.text}
                detail={i === thinkingIndex ? stepText : undefined}
                redacted={block.redacted}
                durationMs={item.durationMs}
              />
            );
          }
          if (block.kind === "image") {
            return (
              <img
                key={i}
                src={`data:${block.image.mimeType};base64,${block.image.data}`}
                alt={t("Assistant image")}
                className="my-2 max-h-[360px] rounded-lg border border-border object-contain"
              />
            );
          }
          return <ToolCardBoundary key={block.id || i} tool={block} stopped={stopped} />;
        })}
        {item.error && item.contextEdit === "removed" ? (
          <RemovedFailure error={item.error} />
        ) : item.error ? (
          <Bubble variant="destructive" className="my-2 max-w-full">
            <BubbleContent data-find-text>{item.error}</BubbleContent>
          </Bubble>
        ) : null}
        {item.contextEdit && !(item.error && item.contextEdit === "removed") ? (
          <ContextEditMark edit={item.contextEdit} />
        ) : null}
        {stopLabel ? (
          <div className="flex items-center gap-1.5 text-micro text-faint">
            <CircleSlash size={11} />
            <span>{stopLabel}</span>
          </div>
        ) : null}
        {canCopy || time || item.usage || onDelete ? (
          <MessageFooter className="mt-1 gap-2 px-0 text-micro tabular-nums text-faint">
            {/* The time stays visible, so it comes first: Copy and the usage details
                are hidden until hover or focus but keep their width. The footer has no
                side padding, so the time lines up with the answer with or without Copy. */}
            {time ? <time dateTime={item.timestamp}>{time}</time> : null}
            {canCopy ? (
              <span className="flex items-center opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100">
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={t("Copy reply")}
                  onClick={() => void copyText(markdown, "Message copied")}
                >
                  <Copy size={11} />
                  {t("Copy")}
                </Button>
              </span>
            ) : null}
            {canRead ? (
              // Stays visible while this reply is read, so it can be stopped without hovering.
              <span
                className={
                  readPhase === "idle"
                    ? "flex items-center opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100"
                    : "flex items-center"
                }
              >
                <Button
                  variant="ghost"
                  size="xs"
                  aria-busy={readPhase === "preparing"}
                  onClick={() => readAloud.toggle(item.id, markdown)}
                >
                  {readPhase === "preparing" ? (
                    <Loader2 size={11} className="animate-spin" />
                  ) : readPhase === "playing" ? (
                    <Square size={11} />
                  ) : (
                    <Volume2 size={11} />
                  )}
                  {readPhase === "idle" ? t("Read aloud") : t("Stop reading")}
                </Button>
              </span>
            ) : null}
            {onDelete ? (
              <span className="flex items-center opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100">
                <DeleteMessageButton item={item} onDelete={onDelete} />
              </span>
            ) : null}
            {item.usage ? (
              <span className="flex items-center gap-2 opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100">
                {item.model ? (
                  <span className="flex items-center gap-1">
                    <Cpu size={10} />
                    {item.model}
                  </span>
                ) : null}
                <span className="flex items-center gap-1">
                  <Hash size={10} />
                  {t("{count}k tokens", {
                    count: Math.round((item.usage.totalTokens ?? 0) / 1000),
                  })}
                </span>
                <span className="flex items-center gap-1">
                  <CircleDollarSign size={10} />${(item.usage.cost?.total ?? 0).toFixed(3)}
                </span>
                {item.durationMs ? (
                  <span className="flex items-center gap-1">
                    <Timer size={10} />
                    {(item.durationMs / 1000).toFixed(1)}s
                  </span>
                ) : null}
              </span>
            ) : null}
          </MessageFooter>
        ) : null}
      </MessageContent>
    </Message>
  );
}

/**
 * A failed reply that pi removed from the model context, for example before
 * it compacted and retried after a context overflow or before an automatic
 * retry. It is history, not the current error, so it is folded.
 */
function RemovedFailure({ error }: { error: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Trace className="my-0.5" data-removed-failure>
      <TraceCollapsible open={open} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger className="text-faint hover:text-subtle [&_svg]:size-3">
          <TraceLine className="gap-1.5 text-micro text-faint">
            <TraceIcon>
              <CircleAlert className="size-3" />
            </TraceIcon>
            <TraceTitle>{t("Failed reply, removed from context")}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="pt-1 text-label leading-5">
          <p data-find-text className="whitespace-pre-wrap">
            {error}
          </p>
          <p className="mt-1 text-micro text-faint">
            {t("pi no longer sends this reply to the model. It stays in the session file.")}
          </p>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

function ThinkingBlock({
  text,
  detail,
  redacted,
  durationMs,
}: {
  text: string;
  detail?: string;
  redacted?: boolean;
  durationMs?: number;
}) {
  const [open, setOpen] = useState(false);
  if (!text && !detail) return null;
  return (
    <Trace className="my-0.5">
      <TraceCollapsible open={open} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger className="text-faint hover:text-subtle [&_svg]:size-3">
          <TraceLine className="gap-1.5 text-micro text-faint">
            <TraceIcon>
              <Brain className="size-3" />
            </TraceIcon>
            <TraceTitle>{redacted ? t("Redacted thinking") : t("Thinking")}</TraceTitle>
            {durationMs ? (
              <TraceDescription className="text-micro text-faint">
                ~{formatDuration(durationMs)}
              </TraceDescription>
            ) : null}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="whitespace-pre-wrap pt-1 text-label leading-5">
          {text}
          {detail ? (
            <div className="mt-2 border-t border-border/60 pt-2 text-subtle">{detail}</div>
          ) : null}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

function formatDuration(ms: number): string {
  // pi stores one duration per assistant message, not per thinking block.
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
}
