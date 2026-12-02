export type {
  Bootstrap,
  Diagnostics,
  MenuCommand,
  PiStatus,
  PiStatusChanged,
  Preferences,
  Settings,
  Theme,
  Workspace,
} from "../mygo";

export const PALETTES = ["amber", "graphite", "teal", "ink"] as const;

export type Palette = (typeof PALETTES)[number];

// Font size bounds in px. They mirror the Go checks in
// `internal/app/service.go` (`SetPreferences`) and the load normalisation in
// `internal/settings/settings.go` (`merge`); change both sides together.
export const CODE_FONT_MIN = 10;
export const CODE_FONT_MAX = 22;
export const UI_SIZE_MIN = 11;
export const UI_SIZE_MAX = 22;

/** Narrows a persisted palette id; unknown values fall back to Amber. */
export function paletteOf(value: string | undefined | null): Palette {
  return PALETTES.includes(value as Palette) ? (value as Palette) : "amber";
}

/**
 * A session's permission mode: "smart" is Default, "auto" is Auto (an AI
 * check approves low-risk calls), "allow" is Full access.
 */
export type PermissionPolicy = "smart" | "auto" | "allow";

export const PERMISSION_MODES: readonly PermissionPolicy[] = ["smart", "auto", "allow"];

/** Narrows a status or setting to a permission mode, or undefined. */
export function permissionModeOf(value: string | undefined | null): PermissionPolicy | undefined {
  return PERMISSION_MODES.includes(value as PermissionPolicy)
    ? (value as PermissionPolicy)
    : undefined;
}

export type RunState = "idle" | "working" | "needs-input" | "error" | "sleeping";
