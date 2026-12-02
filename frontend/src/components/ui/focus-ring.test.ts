import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Bubble, BubbleContent } from "./bubble";
import { Button } from "./button";
import { Checkbox } from "./checkbox";
import { Combobox } from "./combobox";
import { TextInput, Textarea } from "./field";
import { Popover, PopoverTrigger } from "./popover";
import { Select } from "./select";
import { Tooltip, TooltipTrigger } from "./tooltip";
import { Trace, TraceCollapsible, TraceCollapsibleTrigger } from "./trace";

// The focus ring comes from the global `:focus-visible` rule in styles.css. In Tailwind v4,
// `outline-none` sets `--tw-outline-style: none`, and `focus-visible:outline-2` reads that
// variable back, so a focusable control with `outline-none` never shows the ring. Removal
// behind a variant (`[button,a]:outline-none`, `*:has-[…]:outline-none`) counts too.
const removesOutline = /(^|[\s:])outline-(none|hidden)(\s|$)/;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function render(node: ReactElement) {
  act(() => root.render(node));
}

const noop = () => {};

const controls: Array<[string, () => ReactElement, string]> = [
  ["Button", () => createElement(Button, null, "Go"), "button"],
  [
    "Checkbox",
    () => createElement(Checkbox, { checked: false, onCheckedChange: noop, ariaLabel: "Pick" }),
    "[role=checkbox]",
  ],
  ["TextInput", () => createElement(TextInput, { "aria-label": "Name" }), "input"],
  ["Textarea", () => createElement(Textarea, { "aria-label": "Notes" }), "textarea"],
  [
    "Select trigger",
    () =>
      createElement(Select, {
        value: "a",
        options: [{ value: "a", label: "A" }],
        onValueChange: noop,
        ariaLabel: "Choice",
      }),
    "[aria-label=Choice]",
  ],
  [
    "Combobox input",
    () =>
      createElement(Combobox, {
        value: null,
        options: [{ value: "a", label: "A" }],
        onValueChange: noop,
        ariaLabel: "Model",
        emptyLabel: "None",
      }),
    "input",
  ],
  [
    "TooltipTrigger",
    () =>
      createElement(Tooltip, null, createElement(TooltipTrigger, { "aria-label": "Help" }, "?")),
    "button",
  ],
  [
    "TooltipTrigger rendering a Button",
    () =>
      createElement(
        Tooltip,
        null,
        createElement(TooltipTrigger, {
          render: createElement(Button, { size: "icon" }),
          "aria-label": "Help",
        }),
      ),
    "button",
  ],
  [
    "TraceCollapsibleTrigger",
    () =>
      createElement(
        Trace,
        null,
        createElement(
          TraceCollapsible,
          null,
          createElement(TraceCollapsibleTrigger, null, "Thinking"),
        ),
      ),
    "button",
  ],
  [
    "BubbleContent as a button",
    () =>
      createElement(
        Bubble,
        null,
        createElement(BubbleContent, { render: createElement("button", { type: "button" }) }, "Hi"),
      ),
    "button",
  ],
  [
    "PopoverTrigger",
    () => createElement(Popover, null, createElement(PopoverTrigger, { "aria-label": "More" })),
    "button",
  ],
];

describe("focus ring on shared controls", () => {
  it.each(controls)("%s keeps the global outline", (_name, make, selector) => {
    render(make());
    const el = host.querySelector<HTMLElement>(selector);
    expect(el).not.toBeNull();
    expect(el!.className).not.toMatch(removesOutline);
  });

  it("no class string removes the outline and draws its own focus indicator", () => {
    const sources = import.meta.glob<string>("../../**/*.tsx", {
      query: "?raw",
      import: "default",
      eager: true,
    });
    expect(Object.keys(sources).length).toBeGreaterThan(20);
    const offenders: string[] = [];
    for (const [file, text] of Object.entries(sources)) {
      for (const match of text.matchAll(/"[^"\n]*"|`[^`]*`/g)) {
        const literal = match[0];
        if (
          removesOutline.test(literal.slice(1, -1)) &&
          (literal.includes("focus-visible:outline-") || literal.includes("focus-visible:ring"))
        ) {
          offenders.push(`${file}: ${literal}`);
        }
      }
    }
    expect(
      offenders,
      "outline-none/outline-hidden sets outline-style: none in Tailwind v4, and focus-visible:outline-* does not restore it; a focus-visible:ring-* of its own replaces the global ring with a weaker one. Drop both and rely on the global :focus-visible rule.",
    ).toEqual([]);
  });
});
