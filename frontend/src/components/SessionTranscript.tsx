import {
  defaultRangeExtractor,
  elementScroll,
  useVirtualizer,
  type Range,
} from "@tanstack/react-virtual";
import { ArrowDown, Check, CircleAlert, Copy, GitFork, History, Loader2 } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
} from "react";

import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import { Message, MessageContent, MessageFooter } from "@/components/ui/message";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { SessionShell } from "../store/session-shell";
import { cn } from "../lib/cn";
import { copyText } from "../lib/clipboard";
import { messageTime } from "../lib/format";
import { focusIsLost } from "../lib/focus-return";
import { getLocale, subscribeLocale, t } from "../lib/i18n";
import { replyJumpTarget, replyStarts } from "../lib/reply-jump";
import type { ChatItem } from "../lib/transcript";
import { bindTranscriptViewport } from "../lib/transcript-viewport";
import { localizeStartError } from "../lib/start-errors";
import { AssistantMessage, ToolCardBoundary } from "./AssistantMessage";
import { ContextEditMark } from "./ContextEditMark";
import { slimParts, slimTokens } from "./SlimContextDialog";
import { DeleteMessageButton, DeletedMessages, type DeleteRequest } from "./DeletedMessages";
import { EarlierNotice } from "./EarlierNotice";
import { PlanApproved } from "./PlanApproved";
import { ReviewRequestRow, ReviewResultRow } from "./ReviewRows";
import { ErrorBoundary, InlineErrorFallback } from "./ErrorBoundary";
import { TranscriptFindBar, useTranscriptFind } from "./TranscriptFind";

/** A press of Previous reply (-1) or Next reply (1); each press is a new object. */
export type ReplyJumpRequest = { direction: 1 | -1 };

export function SessionTranscript({
  session,
  items,
  uiFontSize,
  findSignal = 0,
  replyJump = null,
  onAnnounce,
  onFork,
  onDelete,
  onRestore,
  onLoadEarlier,
}: {
  session: SessionShell;
  items: ChatItem[];
  /** The interface size. A change remeasures the visible height (WebKit may not report zoom). */
  uiFontSize?: number;
  /** Changes when the user asks to find in the chat; the find bar opens or takes focus. */
  findSignal?: number;
  /** The latest reply jump the user asked for; one made before this transcript mounted is ignored. */
  replyJump?: ReplyJumpRequest | null;
  /** Reads a message out through the session announcer. */
  onAnnounce?: (text: string) => void;
  onFork?: (entryId: string) => void;
  /** Asks to delete a message; absent while messages cannot be deleted (a run is active). */
  onDelete?: (request: DeleteRequest) => void;
  /** Undoes deletions that pi has not applied yet; absent while a run is active. */
  onRestore?: (entryIds: string[]) => void;
  /** Loads the page of history before the loaded entries (ADR-031). */
  onLoadEarlier?: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const viewportBinding = useRef<ReturnType<typeof bindTranscriptViewport> | null>(null);
  const [following, setFollowing] = useState(true);
  const hasItems = items.length > 0;
  const canLoadEarlier = Boolean(session.earlier && onLoadEarlier);
  // Reaching the top loads the earlier page only once the first scroll to the
  // latest message has happened; before it the window starts at the top.
  const settled = useRef(false);
  const loadFromTop = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    loadFromTop.current = canLoadEarlier && !session.loadingEarlier ? onLoadEarlier : undefined;
  }, [canLoadEarlier, session.loadingEarlier, onLoadEarlier]);
  const [focusFirstRow, setFocusFirstRow] = useState(false);
  // The reply a jump moves keyboard focus to; it is rendered until it takes focus.
  const [jumpFocus, setJumpFocus] = useState<{ index: number; id: string } | null>(null);
  // The row that holds keyboard focus stays mounted when it scrolls out of the
  // window, or its focused Copy or Fork button would drop focus to the page
  // (P-095). Focus is tracked in a ref, so focus moves render nothing.
  const itemsRef = useRef(items);
  const focusedRow = useRef<{ index: number; id: string } | null>(null);
  useLayoutEffect(() => {
    itemsRef.current = items;
  }, [items]);
  // Depends on items: the window is computed during render, before the
  // layout effect above updates the ref.
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range);
      // The first row is about to take focus from the Load earlier button.
      if (focusFirstRow && items.length > 0 && !indexes.includes(0)) indexes.unshift(0);
      if (jumpFocus && items[jumpFocus.index]?.id === jumpFocus.id) {
        if (!indexes.includes(jumpFocus.index)) {
          indexes.push(jumpFocus.index);
          indexes.sort((a, b) => a - b);
        }
      }
      const focused = focusedRow.current;
      if (!focused) return indexes;
      // Rows shift when a standalone result row is folded into its call, so
      // the index is a hint and the id decides.
      let index = focused.index;
      if (items[index]?.id !== focused.id) {
        index = items.findIndex((item) => item.id === focused.id);
        if (index < 0) return indexes;
        focusedRow.current = { index, id: focused.id };
      }
      if (indexes.includes(index)) return indexes;
      return [...indexes, index].sort((a, b) => a - b);
    },
    [items, focusFirstRow, jumpFocus],
  );
  const trackFocus = useCallback((event: FocusEvent<HTMLDivElement>) => {
    const row = (event.target as Element).closest<HTMLElement>("[data-index]");
    const index = row ? Number(row.dataset.index) : -1;
    const id = itemsRef.current[index]?.id;
    focusedRow.current = id === undefined ? null : { index, id };
  }, []);
  const clearFocus = useCallback((event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      focusedRow.current = null;
    }
  }, []);
  const getItemKey = useItemKey(items);
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: items.length,
    enabled: hasItems,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 120,
    getItemKey,
    overscan: 8,
    rangeExtractor,
    paddingStart: canLoadEarlier ? PADDING_START + LOAD_EARLIER_HEIGHT : PADDING_START,
    paddingEnd: 40,
    // When the row count or the first or last row changes (an earlier page,
    // a new turn, a fold), the row at the top of the view keeps its offset
    // (#322, P-111). The virtualizer moves its own offset before it picks the
    // rows to render, so a new row above the view that measures other than
    // the estimate moves the offset with it. The negative threshold turns off
    // its pinning to the end on resize: `bindTranscriptViewport` follows the
    // latest output with its glide (#301).
    anchorTo: "end",
    scrollEndThreshold: -1,
    // A scroll event, not polling: the window reaching the first row loads
    // the earlier page.
    onChange(instance) {
      if (settled.current && instance.range?.startIndex === 0 && loadFromTop.current) {
        queueMicrotask(() => loadFromTop.current?.());
      }
    },
    scrollToFn(offset, options, instance) {
      const write = () => elementScroll(offset, options, instance);
      const binding = viewportBinding.current;
      if (binding) binding.adjustScroll(write);
      else write();
    },
  });

  useLayoutEffect(() => {
    const viewport = scrollRef.current;
    const content = contentRef.current;
    setFollowing(true);
    if (!viewport || !content) return;
    const binding = bindTranscriptViewport(viewport, content, setFollowing);
    viewportBinding.current = binding;
    return () => {
      viewportBinding.current = null;
      binding.disconnect();
    };
  }, [hasItems]);

  const reveal = useCallback((write: () => void) => {
    const binding = viewportBinding.current;
    if (binding) binding.reveal(write);
    else write();
  }, []);
  const find = useTranscriptFind({
    items,
    findSignal,
    enabled: hasItems,
    contentRef,
    scrollRef,
    virtualizer,
    reveal,
  });

  // Previous reply and Next reply. The jump is instant, like find and
  // Home/End: a smooth scroll over rows with estimated heights lands short,
  // and an instant jump needs no reduced-motion variant. Moving up leaves
  // follow mode through `reveal`; moving past the last reply follows the
  // latest output again. Keyboard focus moves to the reply only when it was
  // already in the message list or nowhere, so a jump from the composer
  // keeps the caret there; the announcer says where the jump landed.
  const seenJump = useRef(replyJump);
  useEffect(() => {
    if (replyJump === seenJump.current) return;
    seenJump.current = replyJump;
    const viewport = scrollRef.current;
    const binding = viewportBinding.current;
    if (!replyJump || !viewport || !binding) return;
    const replies = replyStarts(items);
    const target = replyJumpTarget(
      replies.map((index) => ({ index, start: virtualizer.measurementsCache[index]?.start ?? 0 })),
      viewport.scrollTop,
      viewport.scrollHeight - viewport.clientHeight,
      replyJump.direction,
    );
    const active = document.activeElement;
    const moveFocus = focusIsLost() || (active instanceof Node && viewport.contains(active));
    if (target.kind === "row") {
      reveal(() => virtualizer.scrollToIndex(target.index, { align: "start" }));
    } else if (target.kind === "latest") {
      binding.scrollToLatest();
    }
    const index = target.kind === "none" ? undefined : target.index;
    if (moveFocus && index !== undefined) setJumpFocus({ index, id: items[index]!.id });
    // Before the first loaded reply, the earlier page loads, so the next
    // press continues into it.
    const loadEarlier = target.kind === "none" && replyJump.direction === -1 && canLoadEarlier;
    if (loadEarlier && !session.loadingEarlier) onLoadEarlier?.();
    onAnnounce?.(
      loadEarlier
        ? t("Loading earlier messages…")
        : target.kind === "none"
          ? replyJump.direction === -1
            ? t("No earlier replies")
            : t("No later replies")
          : target.ordinal !== undefined
            ? t("Reply {current} of {total}", { current: target.ordinal, total: replies.length })
            : t("Showing the latest messages"),
    );
  }, [
    replyJump,
    items,
    virtualizer,
    reveal,
    onAnnounce,
    canLoadEarlier,
    session.loadingEarlier,
    onLoadEarlier,
  ]);
  useLayoutEffect(() => {
    if (!jumpFocus) return;
    const row = contentRef.current?.querySelector<HTMLElement>(`[data-index="${jumpFocus.index}"]`);
    if (row) {
      row.tabIndex = -1;
      row.focus({ preventScroll: true });
    }
    setJumpFocus(null);
  }, [jumpFocus]);

  // Not a dependency of the binding: rebinding would resume following.
  useLayoutEffect(() => {
    viewportBinding.current?.remeasure();
  }, [uiFontSize]);

  // After every commit, so a clamp from rows that got shorter is read before
  // they can grow again (P-111).
  useLayoutEffect(() => {
    viewportBinding.current?.contentChanged();
  });

  // Prepended rows are anchored by the virtualizer (`anchorTo` above). The
  // root page also removes the Load earlier row above the rows; when that
  // moves the first row without adding rows before it, the offset moves with
  // the row.
  const firstRow = useRef<{ id: string; start: number } | null>(null);
  const loadButtonFocused = useRef(false);
  const hadLoadButton = useRef(canLoadEarlier);
  useLayoutEffect(() => {
    const prev = firstRow.current;
    const moved = items[0]?.id === prev?.id ? virtualizer.measurementsCache[0] : undefined;
    const viewport = scrollRef.current;
    if (prev && moved && viewport && moved.start !== prev.start) {
      virtualizer.scrollToOffset(viewport.scrollTop + moved.start - prev.start);
    }
    const first = virtualizer.measurementsCache[0];
    firstRow.current = first && items[0] ? { id: items[0].id, start: first.start } : null;
    // The Load earlier button leaves once the root is loaded. If it held
    // focus, focus moves to the first new row instead of falling to the page.
    if (hadLoadButton.current && !canLoadEarlier && loadButtonFocused.current && focusIsLost()) {
      setFocusFirstRow(true);
    }
    if (!canLoadEarlier) loadButtonFocused.current = false;
    hadLoadButton.current = canLoadEarlier;
  }, [items, canLoadEarlier, virtualizer]);
  useLayoutEffect(() => {
    if (!focusFirstRow) return;
    const row = contentRef.current?.querySelector<HTMLElement>('[data-index="0"]');
    if (row) {
      row.tabIndex = -1;
      row.focus();
    }
    setFocusFirstRow(false);
  }, [focusFirstRow]);

  const settleOnScroll = useCallback(() => {
    const viewport = scrollRef.current;
    if (!settled.current && viewport) {
      settled.current = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1;
    }
  }, []);

  const loadEarlierButton = canLoadEarlier ? (
    <Button
      variant="ghost"
      size="sm"
      // Not disabled while loading: a disabled button drops keyboard focus.
      aria-disabled={session.loadingEarlier || undefined}
      onFocus={() => (loadButtonFocused.current = true)}
      onBlur={(event) => {
        if (event.relatedTarget) loadButtonFocused.current = false;
      }}
      onClick={() => {
        if (!session.loadingEarlier) onLoadEarlier?.();
      }}
    >
      {session.loadingEarlier ? <Loader2 className="animate-spin" /> : <History />}
      {session.loadingEarlier ? t("Loading earlier messages…") : t("Load earlier messages")}
    </Button>
  ) : null;
  const droppedNote = session.droppedEarlyEvents ? (
    <span className="flex items-center gap-1.5 text-label text-subtle">
      <CircleAlert size={13} className="shrink-0" />
      {t(
        "Some updates from pi were lost while this chat started, so what is shown may be incomplete.",
      )}
    </span>
  ) : null;

  if (!hasItems) {
    return (
      <div className="flex min-h-full items-center justify-center px-8">
        <div className="flex flex-col items-center gap-2 text-label text-faint">
          {session.status === "loading" ? (
            <>
              <Loader2 size={16} className="animate-spin text-subtle" />
              {t("Starting pi…")}
            </>
          ) : session.status === "error" ? (
            <span className="max-w-[420px] text-center text-danger">
              {localizeStartError(session.error ?? "")}
            </span>
          ) : loadEarlierButton ? (
            loadEarlierButton
          ) : (
            <>
              <span className="text-body text-subtle">{t("New chat")}</span>
              <span>{t("Ask pi to inspect, change, or explain this project.")}</span>
            </>
          )}
          {droppedNote}
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex h-full flex-col">
      {droppedNote ? (
        <div className="mx-auto flex w-full max-w-chat shrink-0 flex-col gap-1 px-7 pt-3">
          {droppedNote}
        </div>
      ) : null}
      {find.open ? (
        <div className="pointer-events-none absolute inset-x-0 top-2 z-10">
          <div className="mx-auto flex w-full max-w-chat flex-col items-end gap-1 px-5">
            <ErrorBoundary
              region="transcript-find"
              fallback={({ reset, repeated }) => (
                <div className="pointer-events-auto">
                  <InlineErrorFallback
                    message={t("This part of the window hit an error.")}
                    reset={reset}
                    repeated={repeated}
                  />
                </div>
              )}
            >
              <TranscriptFindBar find={find} />
            </ErrorBoundary>
            {canLoadEarlier && onLoadEarlier ? (
              <EarlierNotice
                loading={session.loadingEarlier}
                onLoad={onLoadEarlier}
                className="pointer-events-auto rounded-lg border border-border bg-surface px-2 py-1 shadow-popover"
              />
            ) : null}
          </div>
        </div>
      ) : null}
      {/* Focusable and named, so the keyboard can scroll the history (WebKit
          does not make a scroller focusable on its own). The pane clips its
          overflow, so the focus ring is drawn inside. No native scroll
          anchoring: the virtualizer anchors the rows, and Chrome's own
          adjustment would move the offset behind both it and the follow
          binding (P-111). */}
      <div
        ref={scrollRef}
        tabIndex={0}
        role="region"
        aria-label={t("Messages")}
        onFocus={trackFocus}
        onBlur={clearFocus}
        onScroll={settleOnScroll}
        className="scroll-thin min-h-0 flex-1 overflow-y-auto [overflow-anchor:none] focus-visible:-outline-offset-2"
      >
        {/* No transitions on the list height and the row positions: the
            reduced-motion rule in styles.css gives every property a 0.01ms
            transition, which applies them a frame late, so an anchored
            scroll write is clamped to the old height (P-111). */}
        <div
          ref={contentRef}
          className="relative w-full transition-none"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {loadEarlierButton ? (
            <div
              className="absolute inset-x-0 top-0 flex items-end justify-center"
              style={{ height: PADDING_START + LOAD_EARLIER_HEIGHT }}
            >
              {loadEarlierButton}
            </div>
          ) : null}
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const item = items[virtualRow.index];
            if (!item) return null;
            const isFindCurrent = virtualRow.index === find.currentIndex;
            return (
              <div
                key={virtualRow.key}
                data-index={virtualRow.index}
                data-find-current={isFindCurrent || undefined}
                ref={virtualizer.measureElement}
                // A row takes focus from a reply jump or Load earlier; the
                // scroller clips its overflow, so the ring is drawn inside.
                className="absolute left-0 top-0 w-full transition-none focus-visible:-outline-offset-2"
                style={{ transform: `translateY(${virtualRow.start}px)` }}
              >
                <div
                  className={cn(
                    "mx-auto w-full max-w-chat px-7",
                    isFindCurrent && "rounded-lg bg-brand-soft/60",
                  )}
                >
                  <ErrorBoundary
                    region="transcript-row"
                    // A live row is a new object on every delta, so it retries then.
                    resetKeys={[item]}
                    fallback={({ reset, repeated }) => (
                      <InlineErrorFallback
                        message={t("Could not display this message")}
                        reset={reset}
                        repeated={repeated}
                      />
                    )}
                  >
                    <TranscriptRow
                      item={item}
                      onFork={onFork}
                      onDelete={onDelete}
                      onRestore={onRestore}
                    />
                  </ErrorBoundary>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {!following ? (
        <Tooltip>
          <TooltipTrigger
            onClick={() => viewportBinding.current?.scrollToLatest()}
            className="absolute bottom-3 left-1/2 flex size-7 -translate-x-1/2 items-center justify-center rounded-full border border-border bg-surface text-subtle shadow-sm hover:text-fg"
            aria-label={t("Scroll to latest")}
          >
            <ArrowDown size={13} />
          </TooltipTrigger>
          <TooltipContent>{t("Scroll to latest")}</TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
}

/**
 * The virtualizer's row key function. It keeps its identity while the row ids
 * stay the same: a new function makes the virtualizer measure every row
 * again, and a streaming delta replaces only the live row's object (#301).
 */
function useItemKey(items: ChatItem[]): (index: number) => string | number {
  const [keys, setKeys] = useState(() => rowKeys(items));
  if (sameIds(keys.ids, items)) return keys.get;
  // Adjusting state during render: the new function is used in this render.
  const next = rowKeys(items);
  setKeys(next);
  return next.get;
}

function rowKeys(items: ChatItem[]) {
  const ids = items.map((item) => item.id);
  return { ids, get: (index: number) => ids[index] ?? index };
}

function sameIds(ids: string[], items: ChatItem[]): boolean {
  if (ids.length !== items.length) return false;
  for (let i = 0; i < ids.length; i++) if (ids[i] !== items[i]!.id) return false;
  return true;
}

// The space above the first row, and the Load earlier row above it.
const PADDING_START = 24;
const LOAD_EARLIER_HEIGHT = 40;

// Memoized so a settled row whose object is unchanged does not render again
// while the chat streams. memo also stops LocaleRoot's re-render here, and rows
// call t() and messageTime(), so each row subscribes to the locale itself.
const TranscriptRow = memo(function TranscriptRow({
  item,
  onFork,
  onDelete,
  onRestore,
}: {
  item: ChatItem;
  onFork?: (entryId: string) => void;
  onDelete?: (request: DeleteRequest) => void;
  onRestore?: (entryIds: string[]) => void;
}) {
  useSyncExternalStore(subscribeLocale, getLocale);
  switch (item.kind) {
    case "user":
      return <UserMessage item={item} onFork={onFork} onDelete={onDelete} />;
    case "assistant":
      return (
        <div className="pb-1 pt-4">
          <AssistantMessage item={item} onDelete={item.live ? undefined : onDelete} />
        </div>
      );
    case "deleted":
      // The deleted messages show without actions: they cannot be forked
      // from or deleted again.
      return (
        <DeletedMessages
          item={item}
          onRestore={onRestore}
          renderRow={(row) => <TranscriptRow item={row} />}
        />
      );
    case "tool":
      return (
        <div className="pb-1">
          <ToolCardBoundary tool={item.tool} />
          {item.contextEdit ? <ContextEditMark edit={item.contextEdit} className="mt-1" /> : null}
        </div>
      );
    case "compaction":
      return (
        <Marker variant="separator" className="my-5">
          <MarkerContent className="flex flex-col items-center gap-0.5">
            <span className="text-micro font-medium uppercase tracking-label">
              {t("Context compacted")}
            </span>
            {item.tokensBefore ? (
              <span className="text-micro">
                {t("{count}k tokens summarized", {
                  count: Math.round(item.tokensBefore / 1000),
                })}
              </span>
            ) : null}
          </MarkerContent>
        </Marker>
      );
    case "branch":
      return (
        <Marker variant="border" className="my-4">
          <MarkerContent>
            <span className="mr-2 text-micro font-medium uppercase tracking-label text-faint">
              {t("Branch summary")}
            </span>
            <span data-find-text className="text-label leading-5">
              {item.summary || t("Earlier branch")}
            </span>
          </MarkerContent>
        </Marker>
      );
    case "note":
      return (
        <Marker className="my-3">
          <MarkerContent className="flex flex-col gap-0.5">
            <span data-find-text className="text-label leading-5">
              {item.text}
            </span>
            {item.contextEdit ? <ContextEditMark edit={item.contextEdit} /> : null}
          </MarkerContent>
        </Marker>
      );
    case "slimmed":
      return (
        <Marker variant="separator" className="my-5" data-slimmed>
          <MarkerContent className="flex flex-col items-center gap-0.5">
            <span className="text-micro font-medium uppercase tracking-label">
              {t("Context slimmed")}
            </span>
            <span className="text-micro">
              {[
                ...slimParts(item.slim),
                slimTokens(item.slim.tokens),
                item.keep === 1
                  ? t("last turn kept")
                  : t("last {count} turns kept", { count: item.keep }),
              ].join(" · ")}
            </span>
          </MarkerContent>
        </Marker>
      );
    case "plan-approved":
      return <PlanApproved item={item} />;
    case "review-request":
      return <ReviewRequestRow item={item} />;
    case "review-result":
      return <ReviewResultRow item={item} />;
    case "notification": {
      const failed = item.status === "failed" || item.status === "killed";
      return (
        <Marker className="my-3 items-start">
          <MarkerIcon className={`mt-0.5 ${failed ? "text-danger" : "text-success"}`}>
            {failed ? <CircleAlert size={13} /> : <Check size={13} />}
          </MarkerIcon>
          <MarkerContent className="flex flex-col gap-0.5">
            <span className="text-label leading-5">
              {t("Background task")}
              {item.name ? ` “${item.name}”` : ""}
              {item.status ? ` · ${statusLabel(item.status)}` : ""}
            </span>
            {item.error || item.exitCode != null ? (
              <span className={`text-micro ${failed ? "text-danger" : "text-faint"}`}>
                {item.error ??
                  t("exit {code}", {
                    code: item.exitCode ?? 0,
                  })}
              </span>
            ) : null}
          </MarkerContent>
        </Marker>
      );
    }
  }
});

function statusLabel(status: string): string {
  switch (status) {
    case "completed":
      return t("Completed");
    case "failed":
      return t("Failed");
    case "killed":
      return t("Killed");
    case "running":
      return t("Running");
    default:
      return status;
  }
}

export function UserMessage({
  item,
  onFork,
  onDelete,
}: {
  item: Extract<ChatItem, { kind: "user" }>;
  onFork?: (entryId: string) => void;
  onDelete?: (request: DeleteRequest) => void;
}) {
  const time = messageTime(item.timestamp);
  return (
    <Message align="end" label={time ? t("You, {time}", { time }) : t("You")} className="pb-2 pt-5">
      <MessageContent className="items-end gap-1">
        <Bubble variant="muted" align="end" className="max-w-[88%]">
          <BubbleContent className="whitespace-pre-wrap text-body leading-6">
            <span data-find-text>{item.text}</span>
            {item.images.length ? (
              <span className="mt-2 grid grid-cols-2 gap-2">
                {item.images.map((img, i) => (
                  <img
                    key={i}
                    src={`data:${img.mimeType};base64,${img.data}`}
                    alt={t("Attached")}
                    className="max-h-[280px] rounded-md border border-border object-contain"
                  />
                ))}
              </span>
            ) : null}
          </BubbleContent>
        </Bubble>
        <MessageFooter className="gap-1">
          {item.contextEdit ? <ContextEditMark edit={item.contextEdit} /> : null}
          <span className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100">
            <Button
              variant="ghost"
              size="xs"
              aria-label={t("Copy message")}
              onClick={() => void copyText(item.text, "Message copied")}
            >
              <Copy size={11} />
              {t("Copy")}
            </Button>
            {onFork ? (
              <Button variant="ghost" size="xs" onClick={() => onFork(item.id)}>
                <GitFork size={11} />
                {t("Fork from here")}
              </Button>
            ) : null}
            {onDelete ? <DeleteMessageButton item={item} onDelete={onDelete} /> : null}
          </span>
          {time ? (
            <time dateTime={item.timestamp} className="text-micro tabular-nums text-faint">
              {time}
            </time>
          ) : null}
        </MessageFooter>
      </MessageContent>
    </Message>
  );
}
