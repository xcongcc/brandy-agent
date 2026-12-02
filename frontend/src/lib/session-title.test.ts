import { afterEach, describe, expect, it } from "vitest";

import { setLocale } from "./i18n";
import { oneLineTitle, sessionTitle, summaryTitle, userText } from "./session-title";

afterEach(() => setLocale("en"));

// Expected values follow oneLine and textFromContent in internal/sessions.
describe("session titles", () => {
  it("collapses whitespace the way Go's strings.Fields does", () => {
    expect(oneLineTitle("  fix\tthe\n\n build\u00a0now\u3000ok ")).toBe("fix the build now ok");
    // U+FEFF is not a Go space, U+0085 is.
    expect(oneLineTitle("a\ufeffb\u0085c")).toBe("a\ufeffb c");
    expect(oneLineTitle(" \n\t")).toBe("");
  });

  it("cuts to 90 code points with an ellipsis", () => {
    const exact = "x".repeat(90);
    expect(oneLineTitle(exact)).toBe(exact);
    // 88 letters, then a surrogate pair at code point 89 and two more letters.
    const long = "x".repeat(88) + "😀" + "yz";
    expect(oneLineTitle(long)).toBe("x".repeat(88) + "😀…");
    expect(Array.from(oneLineTitle(long))).toHaveLength(90);
  });

  it("reads text the way textFromContent does", () => {
    expect(userText("plain")).toBe("plain");
    expect(
      userText([
        { type: "text", text: "one" },
        { type: "image", data: "AAAA", mimeType: "image/png" },
        { type: "text", text: "" },
        { type: "text", text: "two" },
      ]),
    ).toBe("one\ntwo");
    expect(userText([{ type: "image", data: "AAAA", mimeType: "image/png" }])).toBe("");
    expect(userText(undefined)).toBe("");
  });

  it("prefers the explicit name, then the first message, then New chat in the UI language", () => {
    expect(sessionTitle({ name: "Named", firstMessage: "first" })).toBe("Named");
    expect(sessionTitle({ name: "", firstMessage: "first" })).toBe("first");
    expect(sessionTitle({ name: "", firstMessage: "" })).toBe("New chat");
    expect(summaryTitle({ title: "" })).toBe("New chat");
    setLocale("zh");
    expect(sessionTitle({ name: "", firstMessage: "" })).toBe("新对话");
    expect(summaryTitle({ title: "" })).toBe("新对话");
    expect(summaryTitle({ title: "Listed" })).toBe("Listed");
  });
});
