import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Attachment, AttachmentAction, AttachmentActions } from "./attachment";
import { Bubble, BubbleContent } from "./bubble";
import { Autocomplete } from "./autocomplete";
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
// A translucent focus ring (`focus-within:ring-ring/50`) is a second, weaker indicator: at 50%
// the brand color falls below 3:1 against the surfaces in most palettes.
const translucentFocusRing =
  /(^|\s)(?:[^\s:]+:)*(?:focus|focus-within|focus-visible):ring-[^\s/]+\/\d+(?=\s|$)/;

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
  [
    "TextInput as a borderless search row",
    () =>
      createElement(TextInput, {
        "aria-label": "Search",
        className:
          "h-9 min-w-0 flex-1 rounded-sm border-0 bg-transparent px-1.5 focus-visible:-outline-offset-2 text-label",
      }),
    "input",
  ],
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
    "Autocomplete input",
    () =>
      createElement(Autocomplete, {
        value: "",
        suggestions: ["a"],
        onValueChange: noop,
        ariaLabel: "API",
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
    "Attachment chip",
    () =>
      createElement(
        Attachment,
        { size: "xs" },
        createElement(
          AttachmentActions,
          null,
          createElement(AttachmentAction, { "aria-label": "Remove" }),
        ),
      ),
    "[data-slot=attachment]",
  ],
  [
    "Attachment remove button",
    () =>
      createElement(
        Attachment,
        { size: "xs" },
        createElement(
          AttachmentActions,
          null,
          createElement(AttachmentAction, { "aria-label": "Remove" }),
        ),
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
    expect(el!.className).not.toMatch(translucentFocusRing);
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
        const classes = literal.slice(1, -1);
        if (
          (removesOutline.test(classes) &&
            (literal.includes("focus-visible:outline-") ||
              literal.includes("focus-visible:ring"))) ||
          translucentFocusRing.test(classes)
        ) {
          offenders.push(`${file}: ${literal}`);
        }
      }
    }
    expect(
      offenders,
      "outline-none/outline-hidden sets outline-style: none in Tailwind v4, and focus-visible:outline-* does not restore it; a focus-visible:ring-* of its own, or a translucent focus/focus-within ring, adds a weaker second indicator. Drop them and rely on the global :focus-visible rule.",
    ).toEqual([]);
  });
});
