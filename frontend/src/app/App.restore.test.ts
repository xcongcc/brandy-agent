import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mockBootstrap } from "../lib/mock";
import { chatSession } from "../lib/test-transcript";
import type { SessionInfo, Summary } from "../mygo";
import { toast } from "../lib/toast";
import { resetOpenSessionsTracking, useChat } from "../store/chat";
import { renderRoot } from "./root";

const { summarySession, startSession, workspaceTrust } = vi.hoisted(() => ({
  summarySession: vi.fn(),
  startSession: vi.fn(),
  workspaceTrust: vi.fn(),
}));
vi.mock("../lib/api", () => ({
  insideShell: true,
  api: new Proxy(
    {},
    {
      get: (_, name: string) => {
        if (name === "bootstrap") return async () => mockBootstrap();
        if (name === "summarySession") return summarySession;
        if (name === "startSession") return startSession;
        if (name === "workspaceTrust") return workspaceTrust;
        if (name === "listSessions") return async () => [];
        if (name === "readSession") return async () => null;
        return name.startsWith("on") ? () => () => {} : async () => undefined;
      },
    },
  ),
}));
vi.mock("../lib/toast", () => ({
  Toaster: () => null,
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    promise: vi.fn(),
  }),
}));

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const lastSession = "brandy-agent:last-session";
const openList = "brandy-agent:open-sessions";
const savedA = "/sessions/a.jsonl";
const savedB = "/sessions/b.jsonl";
let root: Root | null = null;
let pending: ReturnType<typeof Promise.withResolvers<Summary>>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  pending = Promise.withResolvers<Summary>();
  summarySession.mockReset().mockReturnValue(pending.promise);
  startSession.mockReset();
  workspaceTrust.mockReset().mockResolvedValue({ requiresTrust: false });
  resetOpenSessionsTracking();
  localStorage.setItem(lastSession, savedA);
});

afterEach(async () => {
  await act(async () => {
    pending.resolve({ path: "", id: "", title: "", cwd: "", createdAt: "", updatedAt: "" });
    root?.unmount();
  });
  root = null;
  useChat.setState({ activeKey: null, sessions: {} });
  vi.restoreAllMocks();
  localStorage.removeItem(lastSession);
  localStorage.removeItem(openList);
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function mountWithPendingRestore() {
  const container = document.createElement("div");
  document.body.append(container);
  await act(async () => {
    root = renderRoot(container);
  });
  expect(summarySession).toHaveBeenCalledExactlyOnceWith(savedA);
}

async function rejectRestore() {
  await act(async () => pending.reject(new Error("Saved session unavailable")));
}

describe("startup restore failure", () => {
  it("keeps a newer saved selection when the old summary request fails", async () => {
    await mountWithPendingRestore();
    await act(async () => {
      useChat.setState({
        sessions: { b: chatSession({ key: "b", path: savedB, persisted: true, streaming: false }) },
      });
      useChat.getState().setActive("b");
    });
    expect(localStorage.getItem(lastSession)).toBe(savedB);
    await rejectRestore();
    expect(localStorage.getItem(lastSession)).toBe(savedB);
  });

  it("clears the failed restore target when it is unchanged", async () => {
    await mountWithPendingRestore();
    expect(localStorage.getItem(lastSession)).toBe(savedA);
    await rejectRestore();
    expect(localStorage.getItem(lastSession)).toBeNull();
  });

  it("ignores unavailable storage during failed restore cleanup", async () => {
    await mountWithPendingRestore();
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    await rejectRestore();
    expect(read).toHaveBeenCalledWith(lastSession);
    read.mockRestore();
    expect(localStorage.getItem(lastSession)).toBe(savedA);
  });
});

function summary(path: string, title: string): Summary {
  return { path, id: path, title, cwd: "/work", createdAt: "", updatedAt: "" };
}

function sessionInfo(path: string): SessionInfo {
  return {
    id: `live-${path}`,
    piSessionId: path,
    file: path,
    cwd: "/work",
    name: "",
    model: null,
    thinkingLevel: "medium",
    streaming: false,
    compacting: false,
    autoCompaction: true,
    messageCount: 0,
    startedAt: new Date().toISOString(),
  };
}

const savedC = "/sessions/c.jsonl";
const titles: Record<string, string> = {
  [savedA]: "Chat A",
  [savedB]: "Chat B",
  [savedC]: "Chat C",
};

async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  await act(async () => {
    root = renderRoot(container);
  });
}

const row = (title: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((el) =>
    el.textContent?.includes(title),
  );

describe("restoring the open list", () => {
  beforeEach(() => {
    // jsdom has no layout: a 1280 px root docks the sidebar.
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 1280,
    });
    localStorage.setItem(openList, JSON.stringify([savedA, savedB, savedC]));
    localStorage.setItem(lastSession, savedB);
    summarySession.mockImplementation(async (path: string) => summary(path, titles[path]!));
    startSession.mockImplementation(async ({ path }: { path: string }) => sessionInfo(path));
  });
  afterEach(() => {
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  });

  it("starts only the chat shown last and lists the others without pi", async () => {
    await mount();
    expect(summarySession.mock.calls.map(([path]) => path)).toEqual([savedA, savedB, savedC]);
    expect(startSession).toHaveBeenCalledExactlyOnceWith({ path: savedB, cwd: "/work" });
    const { sessions, activeKey } = useChat.getState();
    expect(activeKey).toBe(`live-${savedB}`);
    expect(Object.values(sessions).map((s) => [s.path, s.status])).toEqual([
      [savedA, "dormant"],
      [savedB, "ready"],
      [savedC, "dormant"],
    ]);
    expect(row("Chat A")?.textContent).toContain("Not started");
    expect(row("Chat C")?.textContent).toContain("Not started");
    expect(JSON.parse(localStorage.getItem(openList)!)).toEqual([savedA, savedB, savedC]);

    // Opening a dormant chat starts its pi then.
    await act(async () => {
      const item = row("Chat C")!;
      (item.querySelector<HTMLElement>("[data-tree-row]") ?? item).click();
    });
    expect(startSession).toHaveBeenCalledTimes(2);
    expect(startSession).toHaveBeenLastCalledWith({ path: savedC, cwd: "/work" });
    expect(useChat.getState().activeKey).toBe(`live-${savedC}`);
    expect(useChat.getState().sessions[`path:${savedA}`]?.status).toBe("dormant");
  });

  it("drops a missing file with a notice and keeps the rest", async () => {
    summarySession.mockImplementation(async (path: string) => {
      if (path === savedA) throw new Error("no such file");
      return summary(path, titles[path]!);
    });
    await mount();
    expect(toast.warning).toHaveBeenCalledWith("A chat that was open could not be reopened", {
      description: "Its session file is missing or could not be read.",
    });
    expect(JSON.parse(localStorage.getItem(openList)!)).toEqual([savedB, savedC]);
    expect(startSession).toHaveBeenCalledExactlyOnceWith({ path: savedB, cwd: "/work" });
  });

  it("leaves the last chat dormant until its project's trust is decided", async () => {
    workspaceTrust.mockResolvedValue({ requiresTrust: true, decision: "", workspace: "/work" });
    await mount();
    expect(startSession).not.toHaveBeenCalled();
    expect(useChat.getState().activeKey).toBeNull();
    expect(Object.values(useChat.getState().sessions).map((s) => s.status)).toEqual([
      "dormant",
      "dormant",
      "dormant",
    ]);
  });

  it("leaves the last chat dormant when the user shows another chat first", async () => {
    const summaries = Promise.withResolvers<void>();
    summarySession.mockImplementation(async (path: string) => {
      await summaries.promise;
      return summary(path, titles[path]!);
    });
    await mount();
    await act(async () => {
      useChat.setState({
        sessions: { other: chatSession({ key: "other", path: "/sessions/other.jsonl" }) },
        activeKey: "other",
      });
    });
    await act(async () => summaries.resolve());
    expect(startSession).not.toHaveBeenCalled();
    expect(useChat.getState().activeKey).toBe("other");
    expect(useChat.getState().sessions[`path:${savedB}`]?.status).toBe("dormant");
  });

  describe("opening a dormant chat in a project whose trust is undecided", () => {
    const other = "/other";
    beforeEach(() => {
      summarySession.mockImplementation(async (path: string) => ({
        ...summary(path, titles[path]!),
        cwd: path === savedC ? other : "/work",
      }));
      startSession.mockImplementation(async ({ path, cwd }: { path: string; cwd: string }) => ({
        ...sessionInfo(path),
        cwd,
      }));
      workspaceTrust.mockImplementation(async (path: string) =>
        path === other
          ? { requiresTrust: true, decision: "", path: other, resources: [] }
          : { requiresTrust: false },
      );
    });

    const openC = () =>
      act(async () => {
        const item = row("Chat C")!;
        (item.querySelector<HTMLElement>("[data-tree-row]") ?? item).click();
      });
    const trustDialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
    const button = (name: string) =>
      [...trustDialog()!.querySelectorAll<HTMLButtonElement>("button")].find(
        (el) => el.textContent?.trim() === name,
      )!;

    it("starts it once, after the project is trusted", async () => {
      await mount();
      expect(startSession).toHaveBeenCalledExactlyOnceWith({ path: savedB, cwd: "/work" });
      await openC();
      expect(trustDialog()?.textContent).toContain("Trust this project?");
      expect(startSession).toHaveBeenCalledTimes(1);
      expect(useChat.getState().sessions[`path:${savedC}`]?.status).toBe("dormant");
      await act(async () => button("Trust project").click());
      expect(startSession).toHaveBeenCalledTimes(2);
      expect(startSession).toHaveBeenLastCalledWith({ path: savedC, cwd: other });
      expect(useChat.getState().activeKey).toBe(`live-${savedC}`);
    });

    it("leaves it dormant when the dialog is dismissed", async () => {
      await mount();
      await openC();
      expect(trustDialog()).not.toBeNull();
      await act(async () => {
        trustDialog()!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      });
      expect(trustDialog()).toBeNull();
      expect(startSession).toHaveBeenCalledTimes(1);
      expect(useChat.getState().sessions[`path:${savedC}`]?.status).toBe("dormant");
      expect(useChat.getState().activeKey).toBe(`live-${savedB}`);
    });

    it("does not bring it back when it is closed while the dialog is open", async () => {
      await mount();
      await openC();
      await act(async () => useChat.getState().close(`path:${savedC}`));
      await act(async () => button("Trust project").click());
      expect(startSession).toHaveBeenCalledTimes(1);
      expect(useChat.getState().sessions[`path:${savedC}`]).toBeUndefined();
      expect(JSON.parse(localStorage.getItem(openList)!)).toEqual([savedA, savedB]);
      expect(useChat.getState().activeKey).toBe(`live-${savedB}`);
    });
  });

  it("reads at most four files at once, in order", async () => {
    const paths = Array.from({ length: 7 }, (_, index) => `/sessions/${index}.jsonl`);
    localStorage.setItem(openList, JSON.stringify(paths));
    localStorage.setItem(lastSession, paths[6]!);
    let reading = 0;
    let most = 0;
    summarySession.mockImplementation(async (path: string) => {
      reading++;
      most = Math.max(most, reading);
      await new Promise((resolve) => setTimeout(resolve, 1));
      reading--;
      return summary(path, path);
    });
    await mount();
    await act(async () => {
      await vi.waitFor(() => expect(startSession).toHaveBeenCalled());
    });
    expect(most).toBe(4);
    expect(summarySession.mock.calls.map(([path]) => path)).toEqual(paths);
    expect(Object.values(useChat.getState().sessions).map((s) => s.path)).toEqual(paths);
  });

  it("lists the chats but starts only the deep-linked one", async () => {
    history.replaceState(null, "", `/?session=${encodeURIComponent(savedC)}`);
    // The deep link's read finishes after the restore's, so the restore must
    // leave the last chat dormant by itself.
    const deepRead = Promise.withResolvers<void>();
    let reads = 0;
    summarySession.mockImplementation(async (path: string) => {
      if (path === savedC && reads++ === 0) await deepRead.promise;
      return summary(path, titles[path]!);
    });
    await mount();
    await act(async () => {
      await vi.waitFor(() =>
        expect(useChat.getState().sessions[`path:${savedB}`]?.status).toBe("dormant"),
      );
    });
    expect(startSession).not.toHaveBeenCalled();
    await act(async () => deepRead.resolve());
    await act(async () => {
      await vi.waitFor(() => expect(startSession).toHaveBeenCalled());
    });
    expect(window.location.search).toBe("");
    expect(startSession).toHaveBeenCalledExactlyOnceWith({ path: savedC, cwd: "/work" });
    expect(useChat.getState().activeKey).toBe(`live-${savedC}`);
    expect(useChat.getState().sessions[`path:${savedB}`]?.status).toBe("dormant");
    expect(JSON.parse(localStorage.getItem(openList)!)).toEqual([savedA, savedB, savedC]);
  });
});
