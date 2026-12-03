import { findByRole } from "@testing-library/dom";
import { code } from "@streamdown/code";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getLocale, setLocale } from "../lib/i18n";
import { Markdown } from "./Markdown";

// Records the props of every Streamdown render and still renders the real one.
const streamdownProps = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("streamdown", async (importOriginal) => {
  const actual = await importOriginal<typeof import("streamdown")>();
  const { createElement } = await import("react");
  function RecordingStreamdown(props: Parameters<typeof actual.Streamdown>[0]) {
    streamdownProps.push(props as Record<string, unknown>);
    return createElement(actual.Streamdown, props);
  }
  return { ...actual, Streamdown: RecordingStreamdown };
});

let root: Root | null = null;
// jsdom has no Element.scrollTo; streamdown's code block calls it from a frame.
const scrollTo = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTo");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollTo = () => {};
  streamdownProps.length = 0;
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (scrollTo) Object.defineProperty(Element.prototype, "scrollTo", scrollTo);
  else delete (Element.prototype as Partial<Element>).scrollTo;
  setLocale("en");
});

const text = "```ts\nconst a = 1;\n```";

async function render(value = text, streaming = false) {
  if (!root) {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  await act(async () =>
    root!.render(createElement(Markdown, { text: value, streaming, locale: getLocale() })),
  );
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

describe("Markdown while streaming", () => {
  const tsBlock = "const answer = 42;\nexport default answer;";
  const goBlock = 'package main\n\nfunc main() {\n\tprintln("hi")\n}';
  const settled = [
    "## Result",
    "```ts\n" + tsBlock + "\n```",
    "| Name | Value |\n| --- | --- |\n| a | 1 |",
    "```go\n" + goBlock + "\n```",
    "The tail keeps",
  ].join("\n\n");

  it("does not highlight settled code blocks again while the tail streams", async () => {
    const highlight = vi.spyOn(code, "highlight");
    const settledCalls = () =>
      highlight.mock.calls.filter(([options]) => [tsBlock, goBlock].includes(options.code)).length;

    await render(settled, true);
    await vi.waitFor(() => {
      const highlighted = new Set(highlight.mock.calls.map(([options]) => options.code));
      expect(highlighted.has(tsBlock) && highlighted.has(goBlock)).toBe(true);
    });
    const before = settledCalls();

    let value = settled;
    for (let update = 0; update < 10; update++) {
      value += ` word${update}`;
      await render(value, true);
    }
    expect(settledCalls()).toBe(before);
  });

  it("passes Streamdown options that keep their identity across updates", async () => {
    await render("First", true);
    await render("First words", true);
    await render("First words arrive", true);

    const renders = streamdownProps.filter(
      (props, index, all) => index === 0 || props.children !== all[index - 1]!.children,
    );
    expect(renders.length).toBeGreaterThanOrEqual(3);
    for (let index = 1; index < renders.length; index++) {
      for (const key of Object.keys(renders[index]!)) {
        if (key === "children") continue;
        expect([key, Object.is(renders[index]![key], renders[index - 1]![key])]).toEqual([
          key,
          true,
        ]);
      }
    }
  });
});
