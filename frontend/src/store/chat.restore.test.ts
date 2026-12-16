import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionInfo } from "../mygo";
import { toast } from "../lib/toast";
import { readOpenSessions, resetOpenSessionsTracking, trackOpenSessions, useChat } from "./chat";

const mocks = vi.hoisted(() => ({
  prompt: vi.fn(),
  abortSession: vi.fn(),
  clearQueue: vi.fn(),
  abortRetry: vi.fn(),
  closeSession: vi.fn(),
  getModels: vi.fn(),
  refreshModels: vi.fn(),
  getThinkingLevels: vi.fn(),
  getCommands: vi.fn(),
  getStats: vi.fn(),
  startSession: vi.fn(),
  readSession: vi.fn(),
  readSessionAt: vi.fn(),
  readSessionEarlier: vi.fn(),
  setName: vi.fn(),
  setModel: vi.fn(),
  piConfigSetDefaultModel: vi.fn(),
  setThinking: vi.fn(),
  setAutoCompaction: vi.fn(),
  forkSession: vi.fn(),
  cloneSession: vi.fn(),
  navigateTree: vi.fn(),
  getEntries: vi.fn(),
  respondUI: vi.fn(),
  prepareThinkingOff: vi.fn(),
  compactSession: vi.fn(),
  deleteMessages: vi.fn(),
  restoreMessages: vi.fn(),
  slimContext: vi.fn(),
}));

vi.mock("../lib/api", () => ({ api: mocks }));
vi.mock("../lib/toast", () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    promise: vi.fn(),
  }),
}));

function info(id: string): SessionInfo {
  return {
    id,
    piSessionId: id,
    file: `/sessions/${id}.jsonl`,
    cwd: "/work",
    name: "Session",
    model: null,
    thinkingLevel: "medium",
    streaming: false,
    compacting: false,
    autoCompaction: true,
    messageCount: 0,
    startedAt: new Date().toISOString(),
  };
}

beforeEach(() => {
  useChat.setState({ sessions: {}, activeKey: null, orphan: {} });
  localStorage.clear();
  resetOpenSessionsTracking();
  vi.mocked(toast.error).mockClear();
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.closeSession.mockResolvedValue(undefined);
  mocks.abortSession.mockResolvedValue(undefined);
  mocks.clearQueue.mockResolvedValue({ steering: [], followUp: [] });
  mocks.abortRetry.mockResolvedValue(undefined);
  mocks.getModels.mockResolvedValue([]);
  mocks.refreshModels.mockResolvedValue([]);
  mocks.getThinkingLevels.mockResolvedValue([]);
  mocks.getCommands.mockResolvedValue({ commands: [] });
  mocks.getStats.mockResolvedValue(null);
  mocks.readSession.mockResolvedValue({ entries: [], name: "", firstMessage: "" });
  mocks.readSessionAt.mockResolvedValue({ entries: [], name: "", firstMessage: "" });
});

const file = (id: string) => `/sessions/${id}.jsonl`;
const dormant = (...ids: string[]) =>
  useChat
    .getState()
    .restoreDormant(ids.map((id) => ({ path: file(id), title: `Chat ${id}`, cwd: "/work" })));
const openList = () => JSON.parse(localStorage.getItem("brandy-agent:open-sessions") ?? "null");

describe("dormant chats", () => {
  it("lists restored chats without starting pi and does not show them", () => {
    dormant("a", "b");
    const { sessions, activeKey } = useChat.getState();
    expect(Object.keys(sessions)).toEqual(["path:/sessions/a.jsonl", "path:/sessions/b.jsonl"]);
    expect(sessions["path:/sessions/a.jsonl"]).toMatchObject({
      status: "dormant",
      persisted: true,
      path: file("a"),
      firstMessage: "Chat a",
      cwd: "/work",
    });
    expect(activeKey).toBeNull();
    expect(mocks.startSession).not.toHaveBeenCalled();
    expect(mocks.readSession).not.toHaveBeenCalled();
    useChat.getState().setActive("path:/sessions/a.jsonl");
    expect(useChat.getState().activeKey).toBeNull();
  });

  it("does not add a chat that is already open", async () => {
    mocks.startSession.mockResolvedValueOnce(info("a"));
    await useChat.getState().openSummary({ path: file("a"), title: "A", cwd: "/work" });
    dormant("a", "b");
    expect(Object.keys(useChat.getState().sessions)).toEqual(["a", "path:/sessions/b.jsonl"]);
    expect(useChat.getState().sessions.a!.status).toBe("ready");
  });

  it("starts only the dormant chat that is opened, in its place", async () => {
    dormant("a", "b", "c");
    mocks.startSession.mockResolvedValueOnce(info("b"));
    const opening = useChat.getState().openSummary({ path: file("b"), title: "B", cwd: "/work" });
    expect(Object.keys(useChat.getState().sessions)).toEqual([
      "path:/sessions/a.jsonl",
      "path:/sessions/b.jsonl",
      "path:/sessions/c.jsonl",
    ]);
    expect(useChat.getState().sessions["path:/sessions/b.jsonl"]!.status).toBe("loading");
    expect(useChat.getState().activeKey).toBe("path:/sessions/b.jsonl");
    // A second open while it starts only shows it.
    await useChat.getState().openSummary({ path: file("b"), title: "B", cwd: "/work" });
    await opening;
    expect(mocks.startSession).toHaveBeenCalledExactlyOnceWith({ path: file("b"), cwd: "/work" });
    const { sessions, activeKey } = useChat.getState();
    expect(activeKey).toBe("b");
    expect(sessions.b!.status).toBe("ready");
    expect(sessions["path:/sessions/a.jsonl"]!.status).toBe("dormant");
    expect(sessions["path:/sessions/c.jsonl"]!.status).toBe("dormant");
  });

  it("does not show a dormant chat when the shown chat closes", async () => {
    dormant("a");
    mocks.startSession.mockResolvedValueOnce(info("b"));
    await useChat.getState().openSummary({ path: file("b"), title: "B", cwd: "/work" });
    await useChat.getState().close("b");
    expect(useChat.getState().activeKey).toBeNull();
    expect(useChat.getState().sessions["path:/sessions/a.jsonl"]!.status).toBe("dormant");
    expect(mocks.startSession).toHaveBeenCalledTimes(1);
  });

  it("closes a dormant chat without a pi to close", async () => {
    dormant("a");
    await useChat.getState().close("path:/sessions/a.jsonl");
    expect(useChat.getState().sessions).toEqual({});
    expect(mocks.closeSession).not.toHaveBeenCalled();
  });
});

describe("open list", () => {
  it("does not record when the store module first loads", async () => {
    vi.resetModules();
    const fresh = await import("./chat");
    localStorage.setItem("brandy-agent:open-sessions", JSON.stringify([file("old")]));
    fresh.useChat.getState().restoreDormant([{ path: file("a"), title: "Chat a", cwd: "/work" }]);
    expect(openList()).toEqual([file("old")]);
    fresh.trackOpenSessions();
    expect(openList()).toEqual([file("a")]);
  });

  it("records nothing until restore has read the previous list", async () => {
    localStorage.setItem("brandy-agent:open-sessions", JSON.stringify([file("old")]));
    mocks.startSession.mockResolvedValueOnce(info("a"));
    await useChat.getState().openSummary({ path: file("a"), title: "A", cwd: "/work" });
    expect(readOpenSessions()).toEqual([file("old")]);
    trackOpenSessions();
    expect(openList()).toEqual([file("a")]);
  });

  it("records open saved chats in order, dormant ones too, and drops a closed one", async () => {
    trackOpenSessions();
    expect(openList()).toEqual([]);
    dormant("a", "b");
    expect(openList()).toEqual([file("a"), file("b")]);
    mocks.startSession.mockResolvedValueOnce(info("c"));
    await useChat.getState().openSummary({ path: file("c"), title: "C", cwd: "/work" });
    expect(openList()).toEqual([file("a"), file("b"), file("c")]);
    await useChat.getState().close("path:/sessions/a.jsonl");
    expect(openList()).toEqual([file("b"), file("c")]);
  });

  it("does not list a blank chat until its file exists", async () => {
    trackOpenSessions();
    mocks.startSession.mockResolvedValueOnce({ ...info("blank"), file: "" });
    await useChat.getState().startNew({ cwd: "/work" });
    expect(useChat.getState().sessions.blank).toBeDefined();
    expect(openList()).toEqual([]);
  });

  it("reads only file paths from a stored list", () => {
    localStorage.setItem("brandy-agent:open-sessions", "not json");
    expect(readOpenSessions()).toEqual([]);
    localStorage.setItem("brandy-agent:open-sessions", JSON.stringify({ a: 1 }));
    expect(readOpenSessions()).toEqual([]);
    localStorage.setItem("brandy-agent:open-sessions", JSON.stringify([file("a"), 3, "", null]));
    expect(readOpenSessions()).toEqual([file("a")]);
  });
});
