import userEvent from "@testing-library/user-event";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Checkbox, CheckboxField } from "./checkbox";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const noop = () => {};

it.each<[string, () => ReactElement]>([
  [
    "Checkbox",
    () => createElement(Checkbox, { checked: false, onCheckedChange: noop, ariaLabel: "Pick" }),
  ],
  [
    "CheckboxField",
    () =>
      createElement(CheckboxField, {
        checked: false,
        onCheckedChange: noop,
        ariaLabel: "Pick",
        children: "Pick",
      }),
  ],
])("%s without tabIndex is a tab stop", async (_, element) => {
  act(() => root.render(element()));
  (document.activeElement as HTMLElement | null)?.blur();
  await act(() => userEvent.tab());
  expect(document.activeElement?.getAttribute("role")).toBe("checkbox");
});

it("leaves the tab order with tabIndex -1", async () => {
  act(() =>
    root.render(
      createElement(Checkbox, {
        checked: false,
        onCheckedChange: noop,
        ariaLabel: "Pick",
        tabIndex: -1,
      }),
    ),
  );
  await act(() => userEvent.tab());
  expect(document.activeElement).toBe(document.body);
});
