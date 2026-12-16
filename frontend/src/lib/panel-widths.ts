// Panel widths in CSS px. The interface size zooms them like every other px
// length, so the layout compares them with the App root's zoomed width. The
// bounds mirror the Go checks in `internal/settings/settings.go`
// (`SidebarWidthMin` and the others); change both sides together.
export const SIDEBAR_WIDTH_DEFAULT = 280;
export const SIDEBAR_WIDTH_MIN = 220;
export const SIDEBAR_WIDTH_MAX = 440;
export const RIGHT_WIDTH_DEFAULT = 360;
// The right panel header is designed to fit down to 280 px (docs-dev/ux.md).
export const RIGHT_WIDTH_MIN = 280;
export const RIGHT_WIDTH_MAX = 640;

/**
 * The transcript keeps more than this beside a docked sidebar when the right
 * panel does not dock.
 */
export const TRANSCRIPT_BESIDE_SIDEBAR = 620;
/** The transcript keeps more than this whenever the right panel docks. */
export const TRANSCRIPT_BESIDE_RIGHT = 460;

/** One arrow key press. */
export const RESIZE_STEP = 16;

/** The ids of the panels, for the separators' `aria-controls`. */
export const SIDEBAR_ID = "app-sidebar";
export const RIGHT_PANEL_ID = "app-right-panel";

export type ResizablePanel = "sidebar" | "right";

export interface PanelWidths {
  sidebar: number;
  right: number;
}

export const DEFAULT_PANEL_WIDTHS: PanelWidths = {
  sidebar: SIDEBAR_WIDTH_DEFAULT,
  right: RIGHT_WIDTH_DEFAULT,
};

export const PANEL_WIDTH_RANGE: Record<
  ResizablePanel,
  { min: number; max: number; default: number }
> = {
  sidebar: { min: SIDEBAR_WIDTH_MIN, max: SIDEBAR_WIDTH_MAX, default: SIDEBAR_WIDTH_DEFAULT },
  right: { min: RIGHT_WIDTH_MIN, max: RIGHT_WIDTH_MAX, default: RIGHT_WIDTH_DEFAULT },
};

/** Rounds `width` to whole px inside the panel's range. */
export function clampPanelWidth(panel: ResizablePanel, width: number): number {
  const range = PANEL_WIDTH_RANGE[panel];
  if (!Number.isFinite(width)) return range.default;
  return Math.min(range.max, Math.max(range.min, Math.round(width)));
}

/** The stored widths, or the defaults for a value outside the range (an older file). */
export function panelWidthsOf(settings: {
  sidebarWidth?: number;
  rightWidth?: number;
}): PanelWidths {
  const valid = (panel: ResizablePanel, value: number | undefined) =>
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= PANEL_WIDTH_RANGE[panel].min &&
    value <= PANEL_WIDTH_RANGE[panel].max
      ? value
      : PANEL_WIDTH_RANGE[panel].default;
  return {
    sidebar: valid("sidebar", settings.sidebarWidth),
    right: valid("right", settings.rightWidth),
  };
}

/**
 * Which panels dock at an App root width, in zoomed CSS px:
 * - "both": the sidebar and the right panel dock side by side.
 * - "either": the sidebar docks; the right panel docks only while the
 *   sidebar is closed.
 * - "sidebar": the sidebar docks; the right panel is a sheet.
 * - "none": both open over the transcript.
 *
 * Each panel docks only while the transcript keeps more than
 * `TRANSCRIPT_BESIDE_SIDEBAR` beside the sidebar alone and more than
 * `TRANSCRIPT_BESIDE_RIGHT` beside a docked right panel. At the default
 * widths "sidebar" never occurs and the switches are 900 and 1100 px.
 */
export type PanelFit = "both" | "either" | "sidebar" | "none";

export function panelFit(rootWidth: number, widths: PanelWidths): PanelFit {
  if (rootWidth <= widths.sidebar + TRANSCRIPT_BESIDE_SIDEBAR) return "none";
  if (rootWidth > widths.sidebar + widths.right + TRANSCRIPT_BESIDE_RIGHT) return "both";
  if (rootWidth > widths.right + TRANSCRIPT_BESIDE_RIGHT) return "either";
  return "sidebar";
}

/**
 * The widest a docked panel can be made at this root width without moving a
 * panel that is open and docked into an overlay. `sidebarDocked` and
 * `rightDocked` say which panels are open and docked now.
 */
export function panelWidthLimit(
  panel: ResizablePanel,
  rootWidth: number,
  widths: PanelWidths,
  docked: { sidebar: boolean; right: boolean },
): number {
  const range = PANEL_WIDTH_RANGE[panel];
  let limit: number;
  if (panel === "sidebar") {
    limit = rootWidth - TRANSCRIPT_BESIDE_SIDEBAR - 1;
    if (docked.right)
      limit = Math.min(limit, rootWidth - widths.right - TRANSCRIPT_BESIDE_RIGHT - 1);
  } else {
    const beside = docked.sidebar ? widths.sidebar : 0;
    limit = rootWidth - beside - TRANSCRIPT_BESIDE_RIGHT - 1;
  }
  // Never below the panel's current width or the range minimum: the panel
  // docks at its current width, so that width always fits.
  return Math.min(range.max, Math.max(range.min, widths[panel], limit));
}
