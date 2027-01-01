import { create } from "zustand";

import type { CompactAtResult } from "../mygo";
import { api } from "./api";

/**
 * The percent that makes `PiConfig.SetCompactAt` write the stored threshold
 * again (`piconf.CompactAtStored`). Go reads the stored value when the write
 * runs, so a write for a changed model list cannot bring back a threshold the
 * user has changed meanwhile.
 */
export const COMPACT_AT_STORED = -1;

/** The compaction threshold writes of this window, for Settings → Sessions. */
export const useCompactAtWrites = create<{
  /** How many writes are in flight; the setting's controls wait for them. */
  writing: number;
  /** The models whose own setting the last finished write kept. */
  kept: string[];
}>(() => ({ writing: 0, kept: [] }));

/**
 * Writes the compaction threshold to pi's settings (ADR-046): a percent, 0
 * for off, or `COMPACT_AT_STORED`.
 */
export async function writeCompactAt(percent: number): Promise<CompactAtResult> {
  useCompactAtWrites.setState((state) => ({ writing: state.writing + 1 }));
  try {
    const result = await api.piConfigSetCompactAt(percent);
    useCompactAtWrites.setState({ kept: result.kept });
    return result;
  } finally {
    useCompactAtWrites.setState((state) => ({ writing: state.writing - 1 }));
  }
}
