import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mockBootstrap } from "../lib/mock";
import { chatSession } from "../lib/test-transcript";
import type { Summary } from "../mygo";
import { useChat } from "../store/chat";
import { renderRoot } from "./root";

const summarySession = vi.hoisted(() => vi.fn());
vi.mock("../lib/api", () => ({
  insideShell: true,
  api: new Proxy(
    {},
    {
      get: (_, name: string) => {
        if (name === "bootstrap") return async () => mockBootstrap();
        if (name === "summarySession") return summarySession;
        if (name === "listSessions") return async () => [];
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
