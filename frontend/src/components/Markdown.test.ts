import { findByRole } from "@testing-library/dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getLocale, setLocale } from "../lib/i18n";
import { Markdown } from "./Markdown";

let root: Root | null = null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  setLocale("en");
});

const text = "```ts\nconst a = 1;\n```";

async function render() {
  const container = document.createElement("div");
  document.body.append(container);
  root ??= createRoot(container);
  await act(async () => root!.render(createElement(Markdown, { text, locale: getLocale() })));
  return document.body;
}

describe("Markdown controls", () => {
  it("names the code block buttons through t(), in English and Chinese", async () => {
    const body = await render();
    expect(await findByRole(body, "button", { name: "Copy code" })).toBeDefined();
    expect(await findByRole(body, "button", { name: "Download file" })).toBeDefined();

    // The row passes the new language; the memoized block renders again.
    setLocale("zh");
    await render();
    expect(await findByRole(body, "button", { name: "复制代码" })).toBeDefined();
    expect(await findByRole(body, "button", { name: "下载文件" })).toBeDefined();
  });
});
