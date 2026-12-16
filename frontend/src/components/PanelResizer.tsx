import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { cn } from "../lib/cn";
import { useFocusLeave } from "../lib/focus-return";
import {
  PANEL_WIDTH_RANGE,
  RESIZE_STEP,
  panelWidthLimit,
  type PanelWidths,
  type ResizablePanel,
} from "../lib/panel-widths";

const cssVar: Record<ResizablePanel, string> = {
  sidebar: "--sidebar-width",
  right: "--right-width",
};

/** How long the keys pause before a keyboard width is saved. */
export const KEY_COMMIT_MS = 500;

/** The App root, which holds the width variables and gives the layout width. */
function appRoot(el: HTMLElement | null): HTMLElement | null {
  return el?.closest<HTMLElement>("[data-layout-stage]") ?? null;
}

/**
 * The resize handle on the inner edge of a docked panel, following the WAI-ARIA
 * window splitter pattern: a focusable `separator` whose value is the panel's
 * width in CSS px. Left and Right move the edge by `RESIZE_STEP`, Home and End
 * go to the narrowest and widest width, and Enter or a double-click restores
 * the default. A pointer drags the edge; Escape during a drag puts it back.
 *
 * The widest width keeps the open docked panels docked at the current window
 * width and interface size (`panelWidthLimit`), so resizing never switches the
 * layout to an overlay. While the pointer or keys move the edge, only the App
 * root's CSS variable changes; `onCommit` saves the width when the drag ends,
 * the keys pause, or the handle loses focus, and the App renders again then.
 * When the handle leaves while it holds focus (the panel closed or now
 * overlays), focus goes to `onLeave`.
 */
export function PanelResizer({
  panel,
  label,
  controls,
  widths,
  otherDocked,
  onCommit,
  onLeave,
}: {
  panel: ResizablePanel;
  label: string;
  /** The id of the panel this separator resizes. */
  controls: string;
  widths: PanelWidths;
  /** Whether the other panel is open and docked. */
  otherDocked: boolean;
  onCommit: (width: number) => void;
  /** Where focus goes when the handle leaves while it holds focus. */
  onLeave: () => void;
}) {
  const range = PANEL_WIDTH_RANGE[panel];
  const committed = widths[panel];
  const ref = useFocusLeave<HTMLDivElement>(onLeave);
  // The width on screen while the pointer or keys move the edge, else null.
  const [live, setLive] = useState<number | null>(null);
  const liveRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [max, setMax] = useState<number>(range.max);
  const drag = useRef<{ pointer: number; startX: number; start: number; scale: number } | null>(
    null,
  );
  const keyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef({ widths, otherDocked, onCommit, committed });
  useLayoutEffect(() => {
    latest.current = { widths, otherDocked, onCommit, committed };
  });

  /** The widest width that keeps the layout, measured now. */
  const limit = useCallback(() => {
    const root = appRoot(ref.current);
    if (!root) return range.max;
    const { widths: current, otherDocked: other } = latest.current;
    const next = panelWidthLimit(panel, root.clientWidth, current, {
      sidebar: panel === "sidebar" || other,
      right: panel === "right" || other,
    });
    setMax(next);
    return next;
  }, [panel, range.max]);

  useLayoutEffect(() => {
    limit();
  }, [limit, widths.sidebar, widths.right, otherDocked]);

  const show = useCallback(
    (width: number | null) => {
      const root = appRoot(ref.current);
      const shown = width ?? latest.current.committed;
      root?.style.setProperty(cssVar[panel], `${shown}px`);
      liveRef.current = width;
      setLive(width);
    },
    [panel],
  );

  /** Ends a keyboard or pointer change and saves a width that differs. */
  const finish = useCallback(() => {
    clearTimeout(keyTimer.current);
    keyTimer.current = undefined;
    const width = liveRef.current;
    liveRef.current = null;
    setLive(null);
    if (width !== null && width !== latest.current.committed) latest.current.onCommit(width);
  }, []);

  // A width still waiting for the keys to pause is saved when the handle
  // unmounts (the panel closed or now overlays).
  useLayoutEffect(
    () => () => {
      if (keyTimer.current === undefined) return;
      clearTimeout(keyTimer.current);
      const width = liveRef.current;
      if (width !== null && width !== latest.current.committed) latest.current.onCommit(width);
    },
    [],
  );

  const value = live ?? committed;
  const clamp = (width: number, top: number) =>
    Math.min(top, Math.max(range.min, Math.round(width)));

  const cancelDrag = () => {
    const state = drag.current;
    if (!state) return;
    drag.current = null;
    setDragging(false);
    if (ref.current?.hasPointerCapture?.(state.pointer)) {
      ref.current.releasePointerCapture(state.pointer);
    }
    show(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (drag.current) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancelDrag();
      }
      return;
    }
    // The sidebar grows to the right, the right panel to the left.
    const grow = panel === "sidebar" ? "ArrowRight" : "ArrowLeft";
    const shrink = panel === "sidebar" ? "ArrowLeft" : "ArrowRight";
    const top = limit();
    let next: number;
    if (event.key === grow) next = clamp(value + RESIZE_STEP, top);
    else if (event.key === shrink) next = clamp(value - RESIZE_STEP, top);
    else if (event.key === "Home") next = range.min;
    else if (event.key === "End") next = top;
    // The default always applies; the layout then checks whether it fits.
    else if (event.key === "Enter") next = range.default;
    else return;
    event.preventDefault();
    show(next);
    if (event.key === "Enter") {
      finish();
      return;
    }
    clearTimeout(keyTimer.current);
    keyTimer.current = setTimeout(finish, KEY_COMMIT_MS);
  };

  return (
    <div
      ref={ref}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-controls={controls}
      aria-orientation="vertical"
      aria-valuenow={value}
      aria-valuemin={range.min}
      aria-valuemax={Math.max(max, value)}
      data-panel-resizer={panel}
      data-dragging={dragging ? "" : undefined}
      className="no-drag group/resizer relative z-10 -mx-1 w-2 shrink-0 cursor-col-resize touch-none select-none focus-visible:outline-offset-[-2px]"
      onKeyDown={onKeyDown}
      onBlur={() => {
        if (keyTimer.current !== undefined) finish();
      }}
      onDoubleClick={() => {
        show(range.default);
        finish();
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const root = appRoot(ref.current);
        if (!root) return;
        event.preventDefault();
        if (keyTimer.current !== undefined) finish();
        ref.current?.focus();
        limit();
        // Pointer coordinates are unzoomed px; the widths are zoomed CSS px.
        const scale = root.clientWidth > 0 ? window.innerWidth / root.clientWidth : 1;
        drag.current = {
          pointer: event.pointerId,
          startX: event.clientX,
          start: value,
          scale: scale > 0 ? scale : 1,
        };
        event.currentTarget.setPointerCapture?.(event.pointerId);
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const state = drag.current;
        if (!state || state.pointer !== event.pointerId) return;
        const delta = (event.clientX - state.startX) / state.scale;
        show(clamp(state.start + (panel === "sidebar" ? delta : -delta), max));
      }}
      onPointerUp={(event) => {
        const state = drag.current;
        if (!state || state.pointer !== event.pointerId) return;
        drag.current = null;
        setDragging(false);
        finish();
      }}
      onPointerCancel={cancelDrag}
      onLostPointerCapture={() => {
        if (drag.current) cancelDrag();
      }}
    >
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 transition-colors",
          "group-hover/resizer:bg-border-strong group-data-[dragging]/resizer:bg-ring",
        )}
      />
    </div>
  );
}
