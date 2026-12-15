import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { mockBootstrap } from "../lib/mock";
import type { AgentMessage } from "../lib/pi-types";
import { useChat, type ChatSession } from "../store/chat";
import { renderRoot } from "./root";

// Every IPC call resolves to nothing unless set here; subscriptions return an
// unsubscribe function.
const overrides = vi.hoisted(() => ({}) as Record<string, (...args: unknown[]) => unknown>);
vi.mock("../lib/api", () => ({
  insideShell: false,
  api: new Proxy(
    {},
    {
      get: (_, name: string) =>
        overrides[name] ?? (name.startsWith("on") ? () => () => {} : async () => undefined),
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

// Counts the renders of the regions around the transcript and of the
// transcript itself. Each wrapper renders the real component.
const renders = vi.hoisted(() => new Map<string, number>());
const counted = vi.hoisted(
  () =>
    <P extends object>(name: string, component: (props: P) => unknown) =>
    (props: P) => {
      renders.set(name, (renders.get(name) ?? 0) + 1);
      return createElement(component as never, props as never);
    },
);
vi.mock("../components/TopBar", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../components/TopBar")>();
  return { ...mod, TopBar: counted("TopBar", mod.TopBar) };
});
vi.mock("../components/Sidebar", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../components/Sidebar")>();
  return { ...mod, Sidebar: counted("Sidebar", mod.Sidebar) };
});
vi.mock("../components/Composer", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../components/Composer")>();
  return { ...mod, Composer: counted("Composer", mod.Composer) };
});
vi.mock("../components/RightPanel", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../components/RightPanel")>();
  return { ...mod, RightPanel: counted("RightPanel", mod.RightPanel) };
});
vi.mock("../components/SessionTranscript", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../components/SessionTranscript")>();
  return { ...mod, SessionTranscript: counted("SessionTranscript", mod.SessionTranscript) };
});

let root: Root | null = null;
const initialChat = useChat.getState();

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  // A wide window: the sidebar and the changes panel are both shown.
  const clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => 1600,
  });
  onTestFinished(() => {
    if (clientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", clientWidth);
    else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  });
  overrides.bootstrap = async () => mockBootstrap();
  overrides.listSessions = async () => [];
  overrides.workspaceTrust = async () => ({ requiresTrust: false });
  overrides.getModels = async () => [];
  overrides.getThinkingLevels = async () => [];
  overrides.getCommands = async () => ({ commands: [] });
  overrides.readSession = async () => ({ entries: [], name: "", firstMessage: "" });
  overrides.listFiles = async () => [];
  renders.clear();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  for (const name of Object.keys(overrides)) delete overrides[name];
  useChat.setState(initialChat, true);
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function session(key: string, patch: Partial<ChatSession> = {}): ChatSession {
  return {
    key,
    appId: `app-${key}`,
    cwd: "/work",
    name: "Chat",
    firstMessage: "hello",
    entries: [],
    live: null,
    runs: {},
    streaming: false,
    compacting: false,
    status: "ready",
    models: [],
    thinkingLevels: [],
    autoCompaction: true,
    draft: "",
    commands: [],
    queues: { steering: [], followUp: [] },
    attachments: [],
    dialogs: [],
    statuses: {},
    widgets: {},
    startedAt: 0,
    ...patch,
  } as ChatSession;
}

const apply = (sessionId: string, ev: Record<string, unknown>) =>
  act(async () => useChat.getState().applyEvent({ sessionId, ...ev } as never));

describe("streaming in the App", () => {
  it("renders the transcript, not the regions around it, for each delta", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    await act(async () => {
      root = renderRoot(container);
    });
    await act(async () =>
      useChat.setState({
        activeKey: "s1",
        sessions: { s1: session("s1"), s2: session("s2") },
      }),
    );
    const toggle = document.querySelector<HTMLElement>('[data-panel-toggle="changes"]')!;
    await act(async () => toggle.click());
    const regions = ["TopBar", "Sidebar", "Composer", "RightPanel"];
    for (const name of regions) expect(renders.get(name), name).toBeGreaterThan(0);

    const message = { role: "assistant", content: [] } as unknown as AgentMessage;
    await apply("app-s1", { kind: "event", raw: { type: "agent_start" } });
    await apply("app-s1", { kind: "event", raw: { type: "message_start", message } });
    await apply("app-s1", { kind: "text", contentIndex: 0, delta: "First" });
    let before = new Map(renders);
    for (const delta of [" words", " of", " the", " reply"]) {
      await apply("app-s1", { kind: "text", contentIndex: 0, delta });
    }
    for (const name of regions) expect(renders.get(name), name).toBe(before.get(name));
    // The transcript follows every delta of the shown chat (twice per
    // render under StrictMode).
    expect(renders.get("SessionTranscript")! - before.get("SessionTranscript")!).toBe(8);
    expect(useChat.getState().sessions.s1!.live?.blocks[0]).toEqual({
      kind: "text",
      text: "First words of the reply",
    });

    // A background chat's deltas render nothing in the shown one.
    await apply("app-s2", { kind: "event", raw: { type: "agent_start" } });
    await apply("app-s2", { kind: "event", raw: { type: "message_start", message } });
    before = new Map(renders);
    for (const delta of ["Else", "where"]) {
      await apply("app-s2", { kind: "text", contentIndex: 0, delta });
    }
    for (const name of [...regions, "SessionTranscript"]) {
      expect(renders.get(name), name).toBe(before.get(name));
    }
    expect(useChat.getState().sessions.s2!.live?.blocks[0]).toEqual({
      kind: "text",
      text: "Elsewhere",
    });
  });
});
