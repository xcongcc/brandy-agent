import { describe, expect, it } from "vitest";

import { isImeEnter } from "./ime";

function keydown(init: KeyboardEventInit & { keyCode?: number }) {
  return { nativeEvent: new KeyboardEvent("keydown", init) };
}

describe("isImeEnter", () => {
  it("is true while the input method is composing", () => {
    expect(isImeEnter(keydown({ key: "Enter", isComposing: true }))).toBe(true);
  });

  it("is true for the IME keyCode 229 after composition ended", () => {
    expect(isImeEnter(keydown({ key: "Enter", keyCode: 229 }))).toBe(true);
  });

  it("is false for a plain Enter", () => {
    expect(isImeEnter(keydown({ key: "Enter", keyCode: 13 }))).toBe(false);
  });
});
