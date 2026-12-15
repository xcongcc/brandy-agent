import type { Entry } from "../mygo";

/**
 * Slimming the context (ADR-040): the bridge replaces old tool outputs and
 * images with placeholders and drops old thinking, without a model call.
 * The constants mirror SLIM_KEY, SLIM_STATUS, and the keep bounds in
 * internal/bridge/bridge.ts.
 */
export const SLIM_ENTRY = "brandy-agent-slim";
/** The bridge's preview of what slimming would take out, per turn. */
export const SLIM_STATUS = "brandy-agent:slim";

/**
 * The turns slimming keeps intact by default: the latest exchange and the one
 * before it, so a follow-up that points back one step still finds the output
 * it means. Older outputs have usually been read and answered, and the model
 * can run the tool again.
 */
export const DEFAULT_SLIM_KEEP = 2;
export const SLIM_KEEP_OPTIONS = [1, 2, 3, 5, 10] as const;

/** What slimming takes out: counts and pi's token estimate. */
export type SlimCount = { tools: number; images: number; thinking: number; tokens: number };

/** One turn's share of the preview; age 0 is the newest turn. */
export type SlimTurn = { age: number } & SlimCount;

const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

/**
 * The turns in a SLIM_STATUS text, `{ turns: [[age, tools, images, thinking,
 * tokens], ...] }`. Missing or malformed text reads as null: the page then
 * offers nothing rather than numbers it cannot trust.
 */
export function parseSlimStatus(text: string | undefined): SlimTurn[] | null {
  if (!text) return null;
  try {
    const data = JSON.parse(text) as { turns?: unknown };
    if (!Array.isArray(data?.turns)) return null;
    return data.turns.flatMap((turn): SlimTurn[] =>
      Array.isArray(turn)
        ? [
            {
              age: count(turn[0]),
              tools: count(turn[1]),
              images: count(turn[2]),
              thinking: count(turn[3]),
              tokens: count(turn[4]),
            },
          ]
        : [],
    );
  } catch {
    return null;
  }
}

/** What slimming with `keep` turns kept would take out. */
export function slimPreview(turns: readonly SlimTurn[], keep: number): SlimCount {
  const total: SlimCount = { tools: 0, images: 0, thinking: 0, tokens: 0 };
  for (const turn of turns) {
    if (turn.age < keep) continue;
    total.tools += turn.tools;
    total.images += turn.images;
    total.thinking += turn.thinking;
    total.tokens += turn.tokens;
  }
  return total;
}

export function isEmptySlim(slim: SlimCount): boolean {
  return slim.tools === 0 && slim.images === 0 && slim.thinking === 0;
}

/** The counts and kept turns of a slim record, or null for any other entry. */
export function slimRecordOf(entry: Entry): (SlimCount & { keep: number }) | null {
  if (entry.type !== "custom" || entry.customType !== SLIM_ENTRY) return null;
  const data = (entry.data ?? {}) as Record<string, unknown>;
  return {
    keep: count(data.keep),
    tools: count(data.tools),
    images: count(data.images),
    thinking: count(data.thinking),
    tokens: count(data.tokens),
  };
}
