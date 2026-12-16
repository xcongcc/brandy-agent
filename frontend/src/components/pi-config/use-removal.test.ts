import { afterEach, describe, expect, it } from "vitest";

import { removalFocus } from "./use-removal";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("removalFocus", () => {
  it("returns to the opener while it is in the page and enabled, else to the heading", () => {
    const heading = document.createElement("div");
    const opener = document.createElement("button");
    document.body.append(heading, opener);
    expect(removalFocus(opener, heading)).toBe(opener);
    opener.disabled = true;
    expect(removalFocus(opener, heading)).toBe(heading);
    opener.disabled = false;
    opener.remove();
    expect(removalFocus(opener, heading)).toBe(heading);
    expect(removalFocus(null, heading)).toBe(heading);
  });

  it("treats a button inside a disabled fieldset as disabled", () => {
    const heading = document.createElement("div");
    const fieldset = document.createElement("fieldset");
    const opener = document.createElement("button");
    fieldset.append(opener);
    document.body.append(heading, fieldset);
    fieldset.disabled = true;
    expect(removalFocus(opener, heading)).toBe(heading);
  });
});
