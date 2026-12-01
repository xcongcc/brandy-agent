import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Summary } from "../mygo";
import { useProjectSessions } from "./project-sessions";
import type { Workspace } from "./types";

const listSessions = vi.hoisted(() => vi.fn());
vi.mock("./api", () => ({ api: { listSessions } }));

const recents: Workspace[] = [
  { path: "/a", name: "a", lastOpened: "2026-01-01T00:00:00Z" },
  { path: "/b", name: "b", lastOpened: "2026-01-01T00:00:00Z" },
];

function summary(path: string): Summary {
  return { path, title: path, cwd: path.split("#")[0] ?? "" } as Summary;
}

type Props = { recents: Workspace[]; selected?: string; open: string };

function mount() {
  const container = document.createElement("div");
  const root = createRoot(container);
  const latest: { current: ReturnType<typeof useProjectSessions> | null } = { current: null };
  function Harness(props: Props) {
    latest.current = useProjectSessions(props.recents, props.selected, props.open);
    return null;
  }
  return {
    latest,
    async render(props: Props) {
      await act(async () => root.render(createElement(Harness, props)));
    },
    unmount: () => act(() => root.unmount()),
  };
}

function callsByPath() {
  const counts: Record<string, number> = {};
  for (const [path] of listSessions.mock.calls) counts[path] = (counts[path] ?? 0) + 1;
  return counts;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  listSessions.mockReset();
  listSessions.mockImplementation(async (path: string) => [summary(`${path}#1`)]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("lists each workspace once per project switch, open, and close", async () => {
  const view = mount();
  try {
    await view.render({ recents, selected: "/a", open: "/sessions/a1.jsonl" });
    expect(callsByPath()).toEqual({ "/a": 1, "/b": 1 });

    listSessions.mockClear();
    await view.render({ recents, selected: "/b", open: "/sessions/a1.jsonl" });
    expect(callsByPath()).toEqual({ "/a": 1, "/b": 1 });

    listSessions.mockClear();
    await view.render({ recents, selected: "/c", open: "/sessions/a1.jsonl" });
    expect(callsByPath()).toEqual({ "/a": 1, "/b": 1, "/c": 1 });

    listSessions.mockClear();
    await view.render({
      recents,
      selected: "/c",
      open: "/sessions/a1.jsonl\n/sessions/c1.jsonl",
    });
    expect(callsByPath()).toEqual({ "/a": 1, "/b": 1, "/c": 1 });

    listSessions.mockClear();
    await view.render({ recents, selected: "/c", open: "/sessions/c1.jsonl" });
    expect(callsByPath()).toEqual({ "/a": 1, "/b": 1, "/c": 1 });

    listSessions.mockClear();
    await view.render({ recents, selected: "/c", open: "/sessions/c1.jsonl" });
    expect(listSessions).not.toHaveBeenCalled();
    expect(view.latest.current?.projectSessions["/c"]).toEqual([summary("/c#1")]);
  } finally {
    view.unmount();
  }
});

it("keeps the newer lists when an earlier request finishes last", async () => {
  let finishFirst!: () => void;
  listSessions.mockImplementation((path: string) =>
    path === "/a"
      ? new Promise<Summary[]>((resolve) => {
          finishFirst = () => resolve([summary("/a#stale")]);
        })
      : Promise.resolve([summary(`${path}#1`)]),
  );
  const view = mount();
  try {
    await view.render({ recents: recents.slice(1), selected: "/a", open: "" });
    listSessions.mockImplementation(async (path: string) => [summary(`${path}#fresh`)]);
    await view.render({ recents: recents.slice(1), selected: "/c", open: "" });
    expect(view.latest.current?.projectSessions).toEqual({
      "/b": [summary("/b#fresh")],
      "/c": [summary("/c#fresh")],
    });
    await act(async () => finishFirst());
    expect(view.latest.current?.projectSessions).toEqual({
      "/b": [summary("/b#fresh")],
      "/c": [summary("/c#fresh")],
    });
  } finally {
    view.unmount();
  }
});
