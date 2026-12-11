import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Companion, List } from "../mygo";
import { companionIdFor, useCompanionList } from "./companion-list";

const listCompanions = vi.hoisted(() => vi.fn<(cwd: string) => Promise<List>>());
const adoptCompanion = vi.hoisted(() =>
  vi.fn(async (_cwd: string, scope: string, file: string) => ({ id: `adopted:${scope}:${file}` })),
);
vi.mock("./api", () => ({ api: { listCompanions, adoptCompanion } }));
vi.mock("./toast", () => ({ toast: { error: vi.fn() } }));

function list(name: string): List {
  return {
    companions: [],
    known: [{ id: name, name, avatar: "", hide: [] }],
    issues: [],
    userDir: "/u",
    projectHidden: false,
    renamed: [],
    indexResettable: false,
  };
}

let host: HTMLDivElement;
let root: Root;
let seen: (List | null)[] = [];

function Probe({ cwd, revision }: { cwd: string; revision: number }) {
  const { list: value } = useCompanionList(cwd, revision, true);
  seen.push(value);
  return null;
}

async function render(cwd: string, revision = 0) {
  await act(async () => root.render(createElement(Probe, { cwd, revision })));
}

const latest = () => seen.at(-1)?.known[0]?.name;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  seen = [];
  let calls = 0;
  listCompanions.mockImplementation(async (cwd) => list(`${cwd}#${++calls}`));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  listCompanions.mockReset();
  adoptCompanion.mockClear();
  vi.unstubAllGlobals();
});

describe("useCompanionList", () => {
  it("loads for the project and again when the project or trust changes", async () => {
    await render("/a");
    expect(listCompanions).toHaveBeenLastCalledWith("/a");
    expect(latest()).toBe("/a#1");
    await render("/b");
    expect(latest()).toBe("/b#2");
    await render("/b", 1);
    expect(latest()).toBe("/b#3");
  });

  it("reloads when the window regains focus or becomes visible", async () => {
    await render("/a");
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(latest()).toBe("/a#2");
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(listCompanions).toHaveBeenCalledTimes(2);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(latest()).toBe("/a#3");
  });

  it("stops listening after unmount", async () => {
    await render("/a");
    act(() => root.unmount());
    root = createRoot(host);
    window.dispatchEvent(new Event("focus"));
    expect(listCompanions).toHaveBeenCalledTimes(1);
  });
});

describe("companionIdFor", () => {
  const base: Companion = {
    id: "",
    hide: [],
    name: "Hand",
    description: "",
    prompt: "p",
    avatar: "",
    scope: "project",
    file: "hand.md",
    path: "/repo/.pi/agents/hand.md",
    revision: "r",
    hasModel: false,
    hasTools: false,
  };

  it("adopts a hand-written file before its first chat", async () => {
    expect(await companionIdFor(base, "/repo")).toBe("adopted:project:hand.md");
    expect(adoptCompanion).toHaveBeenCalledWith("/repo", "project", "hand.md");
  });

  it("uses an existing id as is", async () => {
    expect(await companionIdFor({ ...base, id: "known" }, "/repo")).toBe("known");
    expect(adoptCompanion).not.toHaveBeenCalled();
  });
});
