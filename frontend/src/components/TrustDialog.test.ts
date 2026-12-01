import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Info } from "../mygo";
import { TrustDialog } from "./TrustDialog";

function info(over: Partial<Info> = {}): Info {
  return {
    path: "/repo",
    requiresTrust: false,
    resources: [],
    decision: "trusted",
    source: "none",
    effective: true,
    changed: false,
    gitAllowed: false,
    ...over,
  };
}

let container: HTMLDivElement;
let root: Root;

function render(value: Info) {
  act(() =>
    root.render(
      createElement(TrustDialog, {
        info: value,
        open: true,
        onOpenChange: () => {},
        onChoose: () => {},
      }),
    ),
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("names the repository and its shared Git directory for a folder without pi resources", () => {
  render(info({ gitRoot: "/repo", gitCommonDir: "/main/.git" }));
  const text = document.body.textContent ?? "";
  expect(text).toContain(
    "This folder has no pi resources. Trusting it only lets brandy run Git here.",
  );
  expect(text).toContain("Trusting also lets brandy run Git in the repository at /repo.");
  expect(text).toContain("Its Git settings are in /main/.git.");
  expect(text).not.toContain("Resources found");
});

it("lists pi resources and omits Git copy outside a repository", () => {
  render(info({ requiresTrust: true, resources: [".pi/settings.json"], decision: "undecided" }));
  const text = document.body.textContent ?? "";
  expect(text).toContain("Resources found");
  expect(text).toContain(".pi/settings.json");
  expect(text).not.toContain("run Git");
});
