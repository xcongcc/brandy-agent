import { describe, expect, it } from "vitest";

import type { Entry } from "../mygo";
import {
  isEmptySlim,
  parseSlimStatus,
  SLIM_ENTRY,
  slimPreview,
  slimRecordOf,
} from "./context-slim";

describe("context slimming", () => {
  const status = JSON.stringify({
    turns: [
      [0, 1, 0, 1, 100],
      [1, 2, 1, 0, 900],
      [3, 4, 0, 2, 5000],
    ],
  });

  it("reads the bridge's preview and sums the turns older than the kept ones", () => {
    const turns = parseSlimStatus(status)!;
    expect(slimPreview(turns, 1)).toEqual({ tools: 6, images: 1, thinking: 2, tokens: 5900 });
    expect(slimPreview(turns, 2)).toEqual({ tools: 4, images: 0, thinking: 2, tokens: 5000 });
    expect(isEmptySlim(slimPreview(turns, 4))).toBe(true);
  });

  it("reads a missing or malformed preview as unknown", () => {
    expect(parseSlimStatus(undefined)).toBeNull();
    expect(parseSlimStatus("not json")).toBeNull();
    expect(parseSlimStatus('{"turns":5}')).toBeNull();
    // Odd values count as nothing rather than failing the dialog.
    expect(parseSlimStatus('{"turns":[[0,-1,"x",2.5,7],"bad"]}')).toEqual([
      { age: 0, tools: 0, images: 0, thinking: 0, tokens: 7 },
    ]);
  });

  it("reads a slim record and ignores other entries", () => {
    const record = {
      id: "s1",
      type: "custom",
      customType: SLIM_ENTRY,
      data: { ids: ["a"], keep: 2, tools: 1, images: 0, thinking: 3, tokens: 40 },
    } as Entry;
    expect(slimRecordOf(record)).toEqual({ keep: 2, tools: 1, images: 0, thinking: 3, tokens: 40 });
    expect(slimRecordOf({ ...record, customType: "other" } as Entry)).toBeNull();
  });
});
