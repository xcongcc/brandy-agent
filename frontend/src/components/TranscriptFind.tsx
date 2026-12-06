import type { Virtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";

import { TextInput } from "@/components/ui/field";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "../lib/i18n";
import { isImeEnter } from "../lib/ime";
import type { ChatItem } from "../lib/transcript";
import { findInTranscript, findRanges, revealInScrollers } from "../lib/transcript-search";

/** Highlight names; `styles.css` paints them with `::highlight()`. */
export const FIND_MATCH = "transcript-find";
export const FIND_CURRENT = "transcript-find-current";

type HighlightRegistryLike = {
  set(name: string, value: unknown): unknown;
  get(name: string): { clear(): void } | undefined;
  delete(name: string): unknown;
};

/** `CSS.highlights` where the engine has the CSS Custom Highlight API. */
function highlightRegistry(): HighlightRegistryLike | null {
  if (typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight !== "function") {
    return null;
  }
  return CSS.highlights as HighlightRegistryLike;
}

function clearHighlight(registry: HighlightRegistryLike, name: string) {
  // Empty the registered range set before removing its name to invalidate its paint.
  registry.get(name)?.clear();
  registry.delete(name);
}

function clearHighlights() {
  const registry = highlightRegistry();
  if (!registry) return;
  clearHighlight(registry, FIND_MATCH);
  clearHighlight(registry, FIND_CURRENT);
}

/**
 * Find in chat for the virtualized transcript.
 *
 * Matching runs on the transcript data (`findInTranscript`), so rows outside
 * the rendered window are found too; navigation moves one message at a time.
 * Occurrences inside rendered rows are located with DOM ranges and painted
 * with the CSS Custom Highlight API where the engine has it; the rendered
 * messages are never changed. Without the API, the current row's background
 * marks the result. Scrolling goes through `reveal`, which leaves follow mode,
 * so streamed output does not pull the view away from a result. Data changes
 * while the bar is open repaint the highlights but never scroll.
 */
export function useTranscriptFind({
  items,
  findSignal,
  enabled,
  contentRef,
  scrollRef,
  virtualizer,
  reveal,
}: {
  items: ChatItem[];
  /** Changes when the user asks to find (Mod+F, the menu, or the palette). */
  findSignal: number;
  enabled: boolean;
  contentRef: RefObject<HTMLDivElement | null>;
  scrollRef: RefObject<HTMLDivElement | null>;
  virtualizer: Virtualizer<HTMLDivElement, HTMLDivElement>;
  reveal: (write: () => void) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // The current result by row id, with its index as the fallback when that
  // row leaves the results (or changes id) while the transcript updates.
  const [current, setCurrent] = useState<{ id: string; index: number } | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const [jumpRequest, setJumpRequest] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const pendingReveal = useRef<string | null>(null);
  const seenSignal = useRef(findSignal);
  const [announcement, setAnnouncement] = useState("");
  const [announceRequest, setAnnounceRequest] = useState(0);
  const typingPause = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // A keystroke searches once: `changeQuery` and the render that follows ask
  // for the same items and query.
  const lastFind = useRef<{ items: ChatItem[]; query: string; found: number[] } | null>(null);
  const find = useCallback((list: ChatItem[], text: string) => {
    const last = lastFind.current;
    if (last && last.items === list && last.query === text) return last.found;
    const found = findInTranscript(list, text);
    lastFind.current = { items: list, query: text, found };
    return found;
  }, []);

  const matches = useMemo(() => (open ? find(items, query) : []), [open, items, query, find]);
  const position = useMemo(() => {
    if (!matches.length) return -1;
    if (current) {
      const byId = matches.findIndex((index) => items[index]?.id === current.id);
      if (byId !== -1) return byId;
    }
    const base = current?.index ?? 0;
    const after = matches.findIndex((index) => index >= base);
    return after === -1 ? matches.length - 1 : after;
  }, [matches, items, current]);
  const currentIndex = position === -1 ? -1 : matches[position]!;
  const onCurrent = position !== -1 && current !== null && items[currentIndex]?.id === current.id;
  const status = !query.trim()
    ? ""
    : matches.length
      ? t("{current} of {total}", { current: position + 1, total: matches.length })
      : t("No results");

  // The visible counter changes with every keystroke and is not live; the
  // result is announced after a step, and once typing pauses.
  const statusRef = useRef(status);
  statusRef.current = status;
  useEffect(() => {
    if (announceRequest) setAnnouncement(statusRef.current);
  }, [announceRequest]);
  const announce = useCallback(() => setAnnounceRequest((n) => n + 1), []);
  useEffect(() => () => clearTimeout(typingPause.current), []);

  const latest = useRef({ open, query, matches, currentIndex, items });
  latest.current = { open, query, matches, currentIndex, items };

  const paint = useCallback(() => {
    const content = contentRef.current;
    const viewport = scrollRef.current;
    const state = latest.current;
    if (!content || !viewport || !state.open || !state.matches.length) {
      clearHighlights();
      return;
    }
    const wanted = new Set(state.matches);
    const all: Range[] = [];
    let currentRanges: Range[] = [];
    let currentRow: HTMLElement | null = null;
    for (const row of content.querySelectorAll<HTMLElement>("[data-index]")) {
      const index = Number(row.dataset.index);
      if (!wanted.has(index)) continue;
      const ranges = findRanges(row, state.query);
      all.push(...ranges);
      if (index === state.currentIndex) {
        currentRanges = ranges;
        currentRow = row;
      }
    }
    const registry = highlightRegistry();
    if (registry) {
      registry.set(FIND_MATCH, new Highlight(...all));
      if (currentRanges[0]) registry.set(FIND_CURRENT, new Highlight(currentRanges[0]));
      else clearHighlight(registry, FIND_CURRENT);
    }
    const id = state.currentIndex === -1 ? null : state.items[state.currentIndex]?.id;
    if (!currentRow || !pendingReveal.current || pendingReveal.current !== id) return;
    pendingReveal.current = null;
    // Inner scroll boxes first (a code block or table capped in height, a wide
    // line), then the transcript.
    if (currentRanges[0]) revealInScrollers(currentRanges[0], currentRow);
    // The first occurrence when the rendered text has one; a match only in
    // Markdown syntax has none, so the row's top is shown instead.
    const target = (currentRanges[0] ?? currentRow).getBoundingClientRect();
    const view = viewport.getBoundingClientRect();
    const margin = Math.min(48, view.height / 4);
    if (target.top >= view.top + margin && target.bottom <= view.bottom - margin) return;
    const lead = currentRanges[0] ? view.height / 3 : margin;
    const offset = Math.max(0, viewport.scrollTop + target.top - view.top - lead);
    reveal(() => virtualizer.scrollToOffset(offset));
  }, [contentRef, scrollRef, reveal, virtualizer]);

  // Rows mount, stream, and unmount without a render of this component (lazy
  // Markdown, virtualization), so a mutation repaints the highlights, at most
  // once per frame. WebKit 18.2 does not paint highlights that are replaced
  // synchronously on every streamed delta (in a mutation callback or a
  // commit); replaced in an animation frame, they paint.
  useEffect(() => {
    const content = contentRef.current;
    if (!open || !content) return;
    let frame = 0;
    const observer = new MutationObserver(() => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        paint();
      });
    });
    observer.observe(content, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [open, paint, contentRef]);

  // Streamed deltas change `items` (and `matches`) without changing which rows
  // match; the observer above repaints those, so only a different result set
  // repaints here.
  const matchKey = matches.join();
  useLayoutEffect(() => paint(), [paint, open, query, matchKey, currentIndex, jumpRequest]);
  useEffect(() => clearHighlights, []);

  useLayoutEffect(() => {
    if (!focusRequest) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusRequest]);

  const openFind = useCallback(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && !barRef.current?.contains(active)) {
      returnFocus.current = active;
    }
    setOpen(true);
    setFocusRequest((n) => n + 1);
  }, []);

  useEffect(() => {
    if (findSignal === seenSignal.current) return;
    seenSignal.current = findSignal;
    if (enabled) openFind();
  }, [findSignal, enabled, openFind]);

  const close = useCallback(() => {
    setOpen(false);
    setAnnouncement("");
    clearTimeout(typingPause.current);
    pendingReveal.current = null;
    const target = returnFocus.current;
    returnFocus.current = null;
    if (target?.isConnected) target.focus();
  }, []);

  const jump = useCallback(
    (index: number) => {
      const item = items[index];
      if (!item) return;
      setCurrent({ id: item.id, index });
      pendingReveal.current = item.id;
      if (!contentRef.current?.querySelector(`[data-index="${index}"]`)) {
        reveal(() => virtualizer.scrollToIndex(index, { align: "start" }));
      }
      setJumpRequest((n) => n + 1);
    },
    [items, contentRef, reveal, virtualizer],
  );

  const step = useCallback(
    (delta: 1 | -1) => {
      if (!matches.length) return;
      const next = onCurrent
        ? (position + delta + matches.length) % matches.length
        : Math.max(position, 0);
      jump(matches[next]!);
      clearTimeout(typingPause.current);
      announce();
    },
    [matches, onCurrent, position, jump, announce],
  );

  const changeQuery = useCallback(
    (next: string) => {
      setQuery(next);
      // Like a browser: the first result at or below the top of the view.
      const offset = virtualizer.scrollOffset ?? 0;
      const top = virtualizer.getVirtualItems().find((row) => row.end > offset)?.index ?? 0;
      const found = find(items, next);
      const index = found.find((i) => i >= top) ?? found[0];
      if (index === undefined) setCurrent(null);
      else jump(index);
      clearTimeout(typingPause.current);
      typingPause.current = setTimeout(announce, TYPING_PAUSE_MS);
    },
    [items, jump, virtualizer, find, announce],
  );

  return {
    open,
    query,
    status,
    announcement,
    total: matches.length,
    position,
    currentIndex: open ? currentIndex : -1,
    inputRef,
    barRef,
    changeQuery,
    step,
    close,
  };
}

/** How long typing must pause before the result count is announced. */
const TYPING_PAUSE_MS = 600;

const iconButton =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-subtle transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-50";

export function TranscriptFindBar({
  find,
}: {
  find: Pick<
    ReturnType<typeof useTranscriptFind>,
    | "query"
    | "status"
    | "announcement"
    | "total"
    | "inputRef"
    | "barRef"
    | "changeQuery"
    | "step"
    | "close"
  >;
}) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape") return;
    if (e.nativeEvent.isComposing) {
      // The input method cancels its composition; the window's Esc must not stop the run.
      e.stopPropagation();
      return;
    }
    // Handled here, so the window's Esc does not also stop a running chat.
    e.preventDefault();
    find.close();
  };

  const onInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || isImeEnter(e)) return;
    e.preventDefault();
    find.step(e.shiftKey ? -1 : 1);
  };

  return (
    <div
      ref={find.barRef}
      role="search"
      aria-label={t("Find in chat")}
      onKeyDown={onKeyDown}
      className="pointer-events-auto flex items-center gap-0.5 rounded-lg border border-border bg-surface p-1 shadow-popover"
    >
      <Search size={13} aria-hidden className="ml-1.5 shrink-0 text-faint" />
      <TextInput
        ref={find.inputRef}
        value={find.query}
        onChange={(e) => find.changeQuery(e.target.value)}
        onKeyDown={onInputKeyDown}
        placeholder={t("Find in chat…")}
        aria-label={t("Find in chat")}
        spellCheck={false}
        autoComplete="off"
        className="h-7 w-44 min-w-0 rounded-sm border-0 bg-transparent px-1.5 text-label focus-visible:-outline-offset-2"
      />
      <span
        data-slot="find-count"
        className="min-w-16 shrink-0 px-1 text-right text-micro tabular-nums text-faint"
      >
        {find.status}
      </span>
      <span data-slot="find-announcement" aria-live="polite" className="sr-only">
        {find.announcement}
      </span>
      <Tooltip>
        <TooltipTrigger
          onClick={() => find.step(-1)}
          disabled={!find.total}
          aria-label={t("Previous match")}
          className={iconButton}
        >
          <ChevronUp size={14} />
        </TooltipTrigger>
        <TooltipContent side="bottom">{t("Previous match")}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          onClick={() => find.step(1)}
          disabled={!find.total}
          aria-label={t("Next match")}
          className={iconButton}
        >
          <ChevronDown size={14} />
        </TooltipTrigger>
        <TooltipContent side="bottom">{t("Next match")}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger onClick={find.close} aria-label={t("Close find")} className={iconButton}>
          <X size={14} />
        </TooltipTrigger>
        <TooltipContent side="bottom">{t("Close find")}</TooltipContent>
      </Tooltip>
    </div>
  );
}
