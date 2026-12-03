import userEvent from "@testing-library/user-event";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { mockBootstrap } from "../lib/mock";
import type { ExtensionDialog } from "../lib/pi-types";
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

let root: Root | null = null;
// Tests replace store actions such as stop and fork; each test starts from these.
const initialChat = useChat.getState();

// jsdom has no layout observers or media queries. Its zero widths put the
// layout at stage 2, where the sidebar opens over the transcript.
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
  overrides.bootstrap = async () => mockBootstrap();
  overrides.listSessions = async () => [];
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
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

const approval: ExtensionDialog = {
  type: "extension_ui_request",
  id: "d1",
  method: "select",
  title: `brandy-agent:approval\n${JSON.stringify({ tool: "bash", command: "ls", risks: [], floor: [] })}`,
  options: ["Allow once", "Deny"],
} as ExtensionDialog;

async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  await act(async () => {
    root = renderRoot(container);
  });
  return container;
}

const frame = () =>
  act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
const composer = () =>
  document.querySelector<HTMLTextAreaElement>("[data-composer-stage] textarea");
const announcer = () => document.querySelector("[data-session-announcer]");

describe("the interaction dock in the App", () => {
  it("leaves the request pending and the run going on Esc, and moves focus to the composer", async () => {
    const stop = vi.fn(async () => {});
    await mount();
    await act(async () =>
      useChat.setState({
        activeKey: "s1",
        stop,
        sessions: { s1: session("s1", { streaming: true, dialogs: [approval] }) },
      }),
    );
    const request = document.querySelector("[data-dock-request]");
    expect(document.activeElement).toBe(request);
    await act(() => userEvent.keyboard("{Escape}"));
    await frame();
    expect(stop).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(composer());
    expect(document.querySelector("[data-dock-request]")).toBe(request);
  });

  it("announces nothing when a chat opens, and the end of a run in the open chat", async () => {
    await mount();
    await act(async () =>
      useChat.setState({
        activeKey: "s1",
        sessions: {
          s1: session("s1", { dialogs: [approval] }),
          s2: session("s2", { streaming: true }),
        },
      }),
    );
    await frame();
    expect(announcer()?.textContent).toBe("");
    // Switching to a chat whose run is going, then away, announces nothing either.
    await act(async () => useChat.setState({ activeKey: "s2" }));
    await act(async () => useChat.setState({ activeKey: "s1" }));
    await frame();
    expect(announcer()?.textContent).toBe("");
    await act(async () => useChat.setState({ activeKey: "s2" }));
    await act(async () =>
      useChat.setState((state) => ({
        sessions: { ...state.sessions, s2: { ...state.sessions.s2!, streaming: false } },
      })),
    );
    await frame();
    expect(announcer()?.textContent).toBe("Response finished");
  });
});

describe("focus after an action", () => {
  it("moves focus to the composer after Fork from here", async () => {
    // jsdom has no layout: give the transcript a height so its rows render.
    const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("overflow-y-auto") ? 600 : 0;
      },
    });
    onTestFinished(() => {
      if (clientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", clientHeight);
      else Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
    });
    const fork = vi.fn(async () => true);
    await mount();
    await act(async () =>
      useChat.setState({
        activeKey: "s1",
        fork,
        sessions: {
          s1: session("s1", {
            path: "/work/s1.jsonl",
            entries: [
              {
                id: "u1",
                type: "message",
                role: "user",
                message: { role: "user", content: "hello" },
              },
            ] as ChatSession["entries"],
          }),
        },
      }),
    );
    const forkButton = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Fork from here",
    )!;
    forkButton.focus();
    await act(async () => forkButton.click());
    expect(fork).toHaveBeenCalledWith("s1", "u1");
    // The new session remounts the transcript, which takes the focused button with it.
    await act(async () =>
      useChat.setState((state) => ({
        activeKey: "s2",
        sessions: { ...state.sessions, s2: session("s2", { path: "/work/s2.jsonl" }) },
      })),
    );
    await frame();
    expect(document.activeElement).toBe(composer());
  });
});

describe("panels and focus", () => {
  const toggle = () => document.querySelector<HTMLElement>('[data-panel-toggle="sidebar"]')!;
  const sidebar = () => document.querySelector("aside");

  it("focuses the overlay sidebar when it opens and the toggle when it closes", async () => {
    await mount();
    expect(sidebar()).toBeNull();
    toggle().focus();
    await act(async () => toggle().click());
    // The tree's tab stop: the selected project.
    expect(sidebar()?.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.getAttribute("role")).toBe("treeitem");
    expect(document.activeElement?.getAttribute("tabindex")).toBe("0");
    // mockBootstrap reports macOS, so Mod is Command.
    await act(() => userEvent.keyboard("{Meta>}b{/Meta}"));
    expect(sidebar()).toBeNull();
    await frame();
    expect(document.activeElement).toBe(toggle());
  });

  it("focuses the selected tab when the overlay changes panel opens", async () => {
    overrides.listFiles = async () => [];
    onTestFinished(() => void delete overrides.listFiles);
    await mount();
    const changes = document.querySelector<HTMLElement>('[data-panel-toggle="changes"]')!;
    changes.focus();
    await act(async () => changes.click());
    expect(document.activeElement?.getAttribute("role")).toBe("tab");
    expect(document.activeElement?.getAttribute("aria-selected")).toBe("true");
  });

  it("moves focus to the composer after a choice in the overlay sidebar closes it", async () => {
    await mount();
    await act(async () => toggle().click());
    const newChat = [...sidebar()!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "New chat",
    )!;
    newChat.focus();
    await act(async () => newChat.click());
    expect(sidebar()).toBeNull();
    await frame();
    expect(document.activeElement).toBe(composer());
  });
});

describe("the docked sidebar", () => {
  it("keeps focus on a chat row when opening the chat gives its session a new key", async () => {
    // A wide window: the sidebar docks and stays open after a choice.
    const clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 1400,
    });
    onTestFinished(() => {
      if (clientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", clientWidth);
      else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
    });
    await mount();
    const path = "/work/alpha.jsonl";
    const opening = session("path:/work/alpha.jsonl", {
      path,
      name: "alpha",
      status: "loading",
    });
    await act(async () =>
      useChat.setState({ activeKey: opening.key, sessions: { [opening.key]: opening } }),
    );
    const items = () => [...document.querySelectorAll<HTMLElement>('aside [role="treeitem"]')];
    const project = items().find((item) => item.getAttribute("aria-level") === "1")!;
    await act(async () => project.click());
    const row = items().find(
      (item) => item.getAttribute("aria-level") === "2" && item.textContent?.includes("alpha"),
    )!;
    row.focus();
    // pi started: the session moves from its temporary key to pi's.
    await act(async () =>
      useChat.setState({
        activeKey: "live-1",
        sessions: { "live-1": { ...opening, key: "live-1", status: "ready" } },
      }),
    );
    expect(row.isConnected).toBe(true);
    expect(document.activeElement).toBe(row);
  });
});
