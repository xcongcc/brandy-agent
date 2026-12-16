import { describe, expect, it } from "vitest";

import {
  clampPanelWidth,
  DEFAULT_PANEL_WIDTHS,
  panelFit,
  panelWidthLimit,
  panelWidthsOf,
} from "./panel-widths";

describe("panel widths", () => {
  it("clamps and rounds to each panel's range", () => {
    expect(clampPanelWidth("sidebar", 100)).toBe(220);
    expect(clampPanelWidth("sidebar", 300.6)).toBe(301);
    expect(clampPanelWidth("sidebar", 9999)).toBe(440);
    expect(clampPanelWidth("right", 0)).toBe(280);
    expect(clampPanelWidth("right", 700)).toBe(640);
    expect(clampPanelWidth("right", Number.NaN)).toBe(360);
  });

  it("loads the defaults for a missing or out-of-range stored width", () => {
    expect(panelWidthsOf({})).toEqual(DEFAULT_PANEL_WIDTHS);
    expect(panelWidthsOf({ sidebarWidth: 219, rightWidth: 641 })).toEqual(DEFAULT_PANEL_WIDTHS);
    expect(panelWidthsOf({ sidebarWidth: 300.5, rightWidth: 0 })).toEqual(DEFAULT_PANEL_WIDTHS);
    expect(panelWidthsOf({ sidebarWidth: 440, rightWidth: 280 })).toEqual({
      sidebar: 440,
      right: 280,
    });
  });

  it("limits a docked panel so the open docked panels stay docked", () => {
    const docked = { sidebar: true, right: true };
    // Both dock at 1200: the sidebar may grow to 1200 - 360 - 460 - 1.
    const sidebar = panelWidthLimit("sidebar", 1200, DEFAULT_PANEL_WIDTHS, docked);
    expect(sidebar).toBe(379);
    expect(panelFit(1200, { ...DEFAULT_PANEL_WIDTHS, sidebar })).toBe("both");
    expect(panelFit(1200, { ...DEFAULT_PANEL_WIDTHS, sidebar: sidebar + 1 })).toBe("either");
    // With the right panel closed the sidebar only keeps 620 px for the transcript.
    expect(
      panelWidthLimit("sidebar", 1000, DEFAULT_PANEL_WIDTHS, { sidebar: true, right: false }),
    ).toBe(379);
    // The right panel alone, sidebar closed.
    expect(
      panelWidthLimit("right", 1000, DEFAULT_PANEL_WIDTHS, { sidebar: false, right: true }),
    ).toBe(539);
    // Never above the range, never below the current width.
    expect(panelWidthLimit("right", 3000, DEFAULT_PANEL_WIDTHS, docked)).toBe(640);
    expect(panelWidthLimit("right", 1101, DEFAULT_PANEL_WIDTHS, docked)).toBe(360);
  });
});
