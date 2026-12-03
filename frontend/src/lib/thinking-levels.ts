import { t, type MessageKey } from "./i18n";

const labels: Record<string, MessageKey> = {
  off: "off",
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

/** The label for a pi thinking level; a level brandy does not know is shown as is. */
export function thinkingLevelLabel(level: string): string {
  const key = labels[level];
  return key ? t(key) : level;
}

/** pi's thinking levels, lowest first. Keep in sync with `thinkingLevels` in `internal/piconf`. */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/**
 * A model's `thinkingLevelMap` as Go returns it: a string is the value sent to
 * the provider, `null` hides the level, and a missing level uses pi's default.
 */
export type LevelMap = Record<string, string | null>;

/** Levels pi offers only when the map gives them a value. */
const OPT_IN = new Set<string>(["xhigh", "max"]);

/** Longest provider value `SaveProvider` accepts, in UTF-8 bytes. */
export const MAX_EFFORT_BYTES = 100;

/**
 * The levels pi's model picker offers for a model, as pi's
 * `getSupportedThinkingLevels` computes them: only `off` without reasoning;
 * otherwise every level not mapped to `null`, with `xhigh` and `max` only
 * when mapped to a string.
 */
export function supportedLevels(model: {
  reasoning: boolean;
  thinkingLevelMap?: LevelMap;
}): ThinkingLevel[] {
  if (!model.reasoning) return ["off"];
  const map = model.thinkingLevelMap ?? {};
  return THINKING_LEVELS.filter((level) => {
    const value = Object.hasOwn(map, level) ? map[level] : undefined;
    if (value === null) return false;
    return OPT_IN.has(level) ? typeof value === "string" : true;
  });
}

/**
 * How the editor shows a level: `default` (no entry), `hidden` (`null`), or
 * `effort` (a provider value). `xhigh` and `max` are `off` or `effort`; a
 * `null` there is shown as `off`, which is what pi does with it.
 */
export type LevelState = "default" | "hidden" | "effort" | "off";

export function isOptIn(level: string): boolean {
  return OPT_IN.has(level);
}

export function levelState(map: LevelMap | undefined, level: string): LevelState {
  const has = !!map && Object.hasOwn(map, level);
  const value = has ? map[level] : undefined;
  if (typeof value === "string") return "effort";
  if (OPT_IN.has(level)) return "off";
  return value === null ? "hidden" : "default";
}

/**
 * Returns `map` with `level` set to `state`. `effort` keeps the level's
 * current value or starts empty, which `validateLevels` then reports. An
 * empty result is `undefined`, so the row sends no map.
 */
export function setLevel(
  map: LevelMap | undefined,
  level: string,
  state: LevelState,
  effort?: string,
): LevelMap | undefined {
  const next: LevelMap = { ...map };
  if (state === "default" || state === "off") delete next[level];
  else if (state === "hidden") next[level] = null;
  else next[level] = effort ?? (typeof next[level] === "string" ? next[level] : "");
  return Object.keys(next).length > 0 ? next : undefined;
}

export type LevelError = Extract<
  MessageKey,
  "Enter the provider's value." | "Use at most 100 bytes." | "Remove the control characters."
>;

/**
 * The problem with each level value the user changed. A value equal to the
 * loaded one is not checked: brandy does not rewrite it, so a value already in
 * models.json never blocks a save.
 */
export function validateLevels(
  map: LevelMap | undefined,
  loaded: LevelMap | undefined,
): Partial<Record<string, LevelError>> {
  const errors: Partial<Record<string, LevelError>> = {};
  for (const [level, value] of Object.entries(map ?? {})) {
    if (typeof value !== "string") continue;
    if (loaded && Object.hasOwn(loaded, level) && loaded[level] === value) continue;
    const effort = value.trim();
    if (!effort) errors[level] = "Enter the provider's value.";
    else if (new TextEncoder().encode(effort).length > MAX_EFFORT_BYTES)
      errors[level] = "Use at most 100 bytes.";
    else if (hasControl(effort)) errors[level] = "Remove the control characters.";
  }
  return errors;
}

/** Go's `unicode.IsControl`: C0, DEL, and C1. */
function hasControl(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}
