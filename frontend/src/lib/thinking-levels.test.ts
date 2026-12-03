import { describe, expect, it } from "vitest";

import { levelState, setLevel, supportedLevels, validateLevels } from "./thinking-levels";

describe("supportedLevels", () => {
  // The same cases as pi's getSupportedThinkingLevels (pi-ai models.js).
  it.each([
    ["no reasoning", false, undefined, ["off"]],
    ["no reasoning, map ignored", false, { xhigh: "x", off: null }, ["off"]],
    ["no map", true, undefined, ["off", "minimal", "low", "medium", "high"]],
    ["null hides a level", true, { minimal: null, off: null }, ["low", "medium", "high"]],
    [
      "xhigh needs a value",
      true,
      { xhigh: "xhigh" },
      ["off", "minimal", "low", "medium", "high", "xhigh"],
    ],
    [
      "an empty value still offers xhigh",
      true,
      { xhigh: "" },
      ["off", "minimal", "low", "medium", "high", "xhigh"],
    ],
    [
      "null xhigh is not offered",
      true,
      { xhigh: null, max: "max" },
      ["off", "minimal", "low", "medium", "high", "max"],
    ],
    [
      "a mapped level stays offered",
      true,
      { high: "reasoning_high" },
      ["off", "minimal", "low", "medium", "high"],
    ],
    [
      "everything hidden",
      true,
      { off: null, minimal: null, low: null, medium: null, high: null },
      [],
    ],
  ] as const)("%s", (_, reasoning, thinkingLevelMap, want) => {
    expect(supportedLevels({ reasoning, thinkingLevelMap: thinkingLevelMap as never })).toEqual(
      want,
    );
  });
});

describe("levelState and setLevel", () => {
  it("reads the default, hidden, and custom states", () => {
    const map = { off: null, high: "reasoning_high", xhigh: null };
    expect(levelState(map, "off")).toBe("hidden");
    expect(levelState(map, "low")).toBe("default");
    expect(levelState(map, "high")).toBe("effort");
    expect(levelState(map, "xhigh")).toBe("off");
    expect(levelState(map, "max")).toBe("off");
    expect(levelState(undefined, "medium")).toBe("default");
  });

  it("sets, hides, and clears a level and drops an empty map", () => {
    let map = setLevel(undefined, "low", "hidden");
    expect(map).toEqual({ low: null });
    map = setLevel(map, "xhigh", "effort");
    expect(map).toEqual({ low: null, xhigh: "" });
    map = setLevel(map, "xhigh", "effort", "xhigh");
    expect(map).toEqual({ low: null, xhigh: "xhigh" });
    // Choosing Custom value again keeps the typed value.
    expect(setLevel(map, "xhigh", "effort")).toEqual({ low: null, xhigh: "xhigh" });
    map = setLevel(map, "xhigh", "off");
    map = setLevel(map, "low", "default");
    expect(map).toBeUndefined();
  });

  it("does not change the map it was given", () => {
    const map = { high: "h" };
    setLevel(map, "high", "hidden");
    expect(map).toEqual({ high: "h" });
  });
});

describe("validateLevels", () => {
  it("reports each edited value SaveProvider refuses", () => {
    expect(
      validateLevels(
        {
          off: "",
          minimal: "   ",
          low: "x".repeat(101),
          medium: "lo\nw",
          high: "\u0085",
          xhigh: "é".repeat(50),
          max: null,
        },
        undefined,
      ),
    ).toEqual({
      off: "Enter the provider's value.",
      minimal: "Enter the provider's value.",
      low: "Use at most 100 bytes.",
      medium: "Remove the control characters.",
      high: "Remove the control characters.",
    });
    expect(validateLevels({ xhigh: "é".repeat(51) }, undefined)).toEqual({
      xhigh: "Use at most 100 bytes.",
    });
  });

  it("does not check a value that is already in models.json", () => {
    expect(validateLevels({ xhigh: "" }, { xhigh: "" })).toEqual({});
    expect(validateLevels({ xhigh: "" }, { xhigh: "x" })).toEqual({
      xhigh: "Enter the provider's value.",
    });
    expect(validateLevels({ xhigh: "" }, { max: "" })).toEqual({
      xhigh: "Enter the provider's value.",
    });
  });
});
