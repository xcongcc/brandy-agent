import userEvent from "@testing-library/user-event";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { mockBootstrap, mockListCompanions } from "../lib/mock";
import type { SessionInfo } from "../mygo";
import type { ExtensionDialog } from "../lib/pi-types";
import * as sessionTitle from "../lib/session-title";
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
  overrides.workspaceTrust = async () => ({ requiresTrust: false });
  overrides.getModels = async () => [];
  overrides.getThinkingLevels = async () => [];
  overrides.getCommands = async () => ({ commands: [] });
  overrides.readSession = async () => ({ entries: [], name: "", firstMessage: "" });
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
function liveInfo(id: string): SessionInfo {
  return {
    id,
    piSessionId: id,
    file: `/sessions/${id}.jsonl`,
    cwd: "/work",
    name: "Chat",
    model: null,
    thinkingLevel: "medium",
    streaming: false,
    compacting: false,
    autoCompaction: true,
    messageCount: 0,
    startedAt: "2026-01-01T00:00:00Z",
  };
}
const announcer = () => document.querySelector("[data-session-announcer]");

describe("Esc to stop in the App", () => {
  it.each([{ isComposing: true }, { isComposing: false, keyCode: 229 }])(
    "leaves IME Esc to the input method (%j), then stops on ordinary Esc",
    async (init) => {
      const stop = vi.fn(async () => {});
      await mount();
      await act(async () =>
        useChat.setState({
          activeKey: "s1",
          stop,
          sessions: { s1: session("s1", { streaming: true }) },
        }),
      );
      const input = composer()!;
      act(() => input.focus());
      const press = async (init: KeyboardEventInit) => {
        const event = new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
          ...init,
        });
        await act(async () => input.dispatchEvent(event));
        return event;
      };
      expect((await press(init)).defaultPrevented).toBe(false);
      expect(stop).not.toHaveBeenCalled();
      expect((await press({})).defaultPrevented).toBe(true);
      expect(stop).toHaveBeenCalledTimes(1);
    },
  );
});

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
    onTestFinished(() => {
      delete overrides.listFiles;
    });
    await mount();
    const changes = document.querySelector<HTMLElement>('[data-panel-toggle="changes"]')!;
    changes.focus();
    await act(async () => changes.click());
    expect(document.activeElement?.getAttribute("role")).toBe("tab");
    expect(document.activeElement?.getAttribute("aria-selected")).toBe("true");
  });

  it.each(["scrim", "tab"] as const)(
    "handles focus on the right panel %s when the sidebar closes by shortcut",
    async (target) => {
      const clientWidth = vi
        .spyOn(HTMLElement.prototype, "clientWidth", "get")
        .mockReturnValue(1000);
      onTestFinished(() => clientWidth.mockRestore());
      overrides.listFiles = async () => [];
      onTestFinished(() => {
        delete overrides.listFiles;
      });
      await mount();
      const layout = document.querySelector("[data-layout-stage]")!;
      expect(layout.getAttribute("data-layout-stage")).toBe("1");
      const changes = document.querySelector<HTMLElement>('[data-panel-toggle="changes"]')!;
      await act(async () => changes.click());
      const scrim = document.querySelector<HTMLButtonElement>(".right-scrim")!;
      const tab = document.querySelector<HTMLElement>(
        '.right-shell [role="tab"][aria-selected="true"]',
      )!;
      const focused = target === "scrim" ? scrim : tab;
      focused.focus();
      expect(document.activeElement).toBe(focused);
      await act(() => userEvent.keyboard("{Meta>}b{/Meta}"));
      await frame();
      expect(layout.getAttribute("data-layout-stage")).toBe("0");
      expect(tab.isConnected).toBe(true);
      expect(document.activeElement).toBe(target === "scrim" ? changes : tab);
    },
  );

  it("moves focus to the composer after a choice in the overlay sidebar closes it", async () => {
    const pending = Promise.withResolvers<SessionInfo>();
    overrides.startSession = () => pending.promise;
    await mount();
    await act(async () => toggle().click());
    const newChat = [...sidebar()!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "New chat",
    )!;
    newChat.focus();
    await act(async () => newChat.click());
    expect(sidebar()).toBeNull();
    await frame();
    expect(composer()?.disabled).toBe(true);
    expect(document.activeElement).toBe(toggle());
    await act(async () => pending.resolve(liveInfo("new-live")));
    await frame();
    expect(useChat.getState().activeKey).toBe("new-live");
    expect(document.activeElement).toBe(composer());
  });
});

describe("the docked sidebar", () => {
  beforeEach(() => {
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
  });

  it("keeps Alpha focused while Beta streams in the background", async () => {
    const saved = {
      path: "/work/saved.jsonl",
      id: "saved",
      title: "Saved chat",
      cwd: "/work",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const updatedAt = Date.parse(saved.updatedAt);
    const clock = vi.spyOn(Date, "now").mockReturnValue(updatedAt + 59_000);
    onTestFinished(() => clock.mockRestore());
    const listSessions = overrides.listSessions;
    overrides.listSessions = async (cwd) => (cwd === saved.cwd ? [saved] : []);
    onTestFinished(() => {
      if (listSessions) overrides.listSessions = listSessions;
      else delete overrides.listSessions;
    });
    const container = await mount();
    const alpha = session("alpha", {
      path: "/work/alpha.jsonl",
      name: "Alpha",
      draft: "Unsent in Alpha",
    });
    const beta = session("beta", { path: "/work/beta.jsonl", name: "Beta" });
    await act(async () => useChat.setState({ activeKey: alpha.key, sessions: { alpha, beta } }));

    const row = (path: string) =>
      container.querySelector<HTMLElement>(`aside [data-tree-id="chat:${path}"]`)!;
    const alphaRow = row(alpha.path!);
    const betaRow = row(beta.path!);
    const betaMeta = () => betaRow.querySelector('[id$="-meta"]')?.textContent;
    const alphaComposer = composer();
    expect(alphaComposer?.value).toBe(alpha.draft);
    expect(alphaRow.getAttribute("aria-current")).toBe("true");
    expect(betaMeta()).toBe("Open");
    await act(async () => alphaRow.focus());
    expect(document.activeElement).toBe(alphaRow);

    const apply = useChat.getState().applyEvent;
    const sessionId = beta.appId!;
    await act(async () => apply({ sessionId, kind: "event", raw: { type: "agent_start" } }));
    await act(async () =>
      apply({
        sessionId,
        kind: "event",
        raw: { type: "message_start", message: { role: "assistant", content: [] } },
      }),
    );
    expect(betaMeta()).toBe("Working");
    const savedRow = row(saved.path);
    const savedAge = () => savedRow.querySelector('[id$="-meta"]')?.textContent;
    const savedName = () =>
      savedRow
        .getAttribute("aria-labelledby")!
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" ");
    expect(savedAge()).toBe("just now");
    expect(savedName()).toBe("Saved chat just now");
    clock.mockReturnValue(updatedAt + 60_000);

    // Sidebar builds the live row with sessionTitle(Beta); App's notification
    // effect only calls it for Beta if Beta stops running, outside this sample.
    const title = vi.spyOn(sessionTitle, "sessionTitle");
    onTestFinished(() => title.mockRestore());
    const betaRowBuilds: number[] = [];
    let text = "";
    for (const delta of ["Found the ", "configuration. ", "Checking it now."]) {
      title.mockClear();
      await act(async () => apply({ sessionId, kind: "text", contentIndex: 0, delta }));
      const { activeKey, sessions } = useChat.getState();
      const updatedBeta = sessions[beta.key];
      betaRowBuilds.push(
        title.mock.calls.filter(
          ([{ name, firstMessage }]) => name === beta.name && firstMessage === beta.firstMessage,
        ).length,
      );

      text += delta;
      expect(updatedBeta?.live?.blocks).toEqual([{ kind: "text", text }]);
      expect(activeKey).toBe(alpha.key);
      expect(row(alpha.path!)).toBe(alphaRow);
      expect(alphaRow.getAttribute("aria-current")).toBe("true");
      expect(document.activeElement).toBe(alphaRow);
      expect(composer()).toBe(alphaComposer);
      expect(alphaComposer?.value).toBe(alpha.draft);
      expect(row(beta.path!)).toBe(betaRow);
      expect(betaRow.getAttribute("aria-current")).toBeNull();
      expect(betaRow.textContent).toContain(beta.name);
      expect(betaMeta()).toBe("Working");
      expect(container.textContent).not.toContain(text.trim());
    }
    expect(betaRowBuilds).toEqual([0, 0, 0]);
    expect(row(saved.path)).toBe(savedRow);
    // Text deltas do not render the sidebar at all (#301). Ages are computed
    // when a row renders, so the next render shows the clock's age.
    expect(savedAge()).toBe("just now");

    await act(async () =>
      apply({
        sessionId,
        kind: "event",
        raw: { type: "session_info_changed", name: "Renamed Beta" },
      }),
    );
    expect(row(saved.path)).toBe(savedRow);
    expect(savedAge()).toBe("1 minute ago");
    expect(savedName()).toBe("Saved chat 1 minute ago");
    expect(row(beta.path!)).toBe(betaRow);
    expect(betaRow.textContent).toContain("Renamed Beta");
    expect(betaMeta()).toBe("Working");
    await act(async () => apply({ sessionId, kind: "event", raw: { type: "agent_settled" } }));
    expect(row(beta.path!)).toBe(betaRow);
    expect(betaMeta()).toBe("Open");
    expect(document.activeElement).toBe(alphaRow);
  });

  it("keeps focus on a chat row when opening the chat gives its session a new key", async () => {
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

describe("explicit session focus", () => {
  for (const outcome of ["success", "failure", "moved", "closed"] as const) {
    it(`handles a pending new chat: ${outcome}`, async () => {
      const pending = Promise.withResolvers<SessionInfo>();
      overrides.startSession = () => pending.promise;
      await mount();
      const toggle = document.querySelector<HTMLElement>('[data-panel-toggle="sidebar"]')!;
      await act(async () => toggle.click());
      const button = [...document.querySelectorAll("aside button")].find(
        (el) => el.textContent?.trim() === "New chat",
      )! as HTMLElement;
      await act(async () => {
        button.focus();
        button.click();
      });
      await frame();
      const key = useChat.getState().activeKey!;
      expect(key).toMatch(/^new:/);
      expect(composer()?.disabled).toBe(true);
      if (outcome === "moved") {
        await act(async () =>
          document.querySelector<HTMLElement>('[data-panel-toggle="changes"]')!.focus(),
        );
      } else if (outcome === "closed") {
        await act(async () => useChat.getState().close(key));
      }
      const before = document.activeElement;
      await act(async () => {
        if (outcome === "failure") pending.reject(new Error("start failed"));
        else pending.resolve(liveInfo("new-live"));
      });
      await frame();
      if (outcome === "success") expect(document.activeElement).toBe(composer());
      else expect(document.activeElement).toBe(before);
    });
  }
});

describe("ordinary session choices", () => {
  function wide() {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 1400,
    });
    onTestFinished(() => {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, "clientWidth", descriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
    });
  }
  const row = (title: string) =>
    [...document.querySelectorAll<HTMLElement>('aside [role="treeitem"]')].find(
      (el) => el.getAttribute("aria-level") === "2" && el.textContent?.includes(title),
    )!;
  async function choose(el: HTMLElement) {
    await act(async () => {
      el.focus();
      (el.querySelector<HTMLElement>("[data-tree-row]") ?? el).click();
    });
    await frame();
  }
  it("focuses an open chat, including reselecting it, at the end of its draft", async () => {
    wide();
    await mount();
    await act(async () =>
      useChat.setState({
        activeKey: "a",
        sessions: {
          a: session("a", { name: "Alpha", draft: "hello" }),
          b: session("b", { name: "Beta", draft: "world!" }),
        },
      }),
    );
    const project = document.querySelector<HTMLElement>('aside [aria-level="1"]')!;
    await choose(project);
    await choose(row("Beta"));
    expect(useChat.getState().activeKey).toBe("b");
    expect(document.activeElement).toBe(composer());
    expect(composer()?.selectionStart).toBe(6);
    expect(composer()?.selectionEnd).toBe(6);
    await choose(row("Beta"));
    expect(document.activeElement).toBe(composer());
    expect(composer()?.selectionStart).toBe(6);
  });
  for (const layout of ["docked", "overlay"] as const) {
    it(`respects request focus ownership from the ${layout} sidebar`, async () => {
      if (layout === "docked") wide();
      await mount();
      const cwd = mockBootstrap().recents[0]!.path;
      await act(async () =>
        useChat.setState({
          activeKey: "a",
          sessions: {
            a: session("a", { cwd, name: "Alpha" }),
            b: session("b", { cwd, name: "Beta", draft: "world!", dialogs: [approval] }),
          },
        }),
      );
      if (layout === "overlay") {
        await act(async () =>
          document.querySelector<HTMLElement>('[data-panel-toggle="sidebar"]')!.click(),
        );
      }
      if (!row("Beta"))
        await choose(document.querySelector<HTMLElement>('aside [aria-level="1"]')!);
      await choose(row("Beta"));
      expect(useChat.getState().activeKey).toBe("b");
      const request = document.querySelector("[data-dock-request]");
      expect(request).not.toBeNull();
      if (layout === "overlay") {
        expect(document.querySelector("aside")).toBeNull();
        expect(document.activeElement).toBe(request);
      } else {
        expect(document.activeElement).toBe(composer());
        expect(composer()?.selectionStart).toBe(6);
      }
      expect(useChat.getState().sessions.b?.dialogs).toEqual([approval]);
    });
  }
  it("opens history and focuses only after its provisional key is adopted", async () => {
    wide();
    const cwd = mockBootstrap().recents[0]!.path;
    const path = "/sessions/history.jsonl";
    overrides.listSessions = async () => [
      { id: "history", title: "Historical chat", path, cwd, createdAt: "", updatedAt: "" },
    ];
    const pending = Promise.withResolvers<SessionInfo>();
    overrides.startSession = () => pending.promise;
    await mount();
    const project = document.querySelector<HTMLElement>('aside [aria-level="1"]')!;
    if (!row("Historical chat")) await choose(project);
    const history = row("Historical chat");
    await choose(history);
    expect(useChat.getState().activeKey).toBe(`path:${path}`);
    expect(composer()?.disabled).toBe(true);
    expect(document.activeElement).toBe(history);
    await act(async () => pending.resolve(liveInfo("history")));
    await frame();
    expect(useChat.getState().activeKey).toBe("history");
    expect(document.activeElement).toBe(composer());
  });
  it("focuses the synchronously selected companion reuse without relying on a new key", async () => {
    wide();
    overrides.listCompanions = async () => mockListCompanions("/work");
    await mount();
    await act(async () =>
      useChat.setState({
        activeKey: "a",
        sessions: { a: session("a", { draft: "saved draft" }) },
        startNew: async () => "a",
      }),
    );
    const companion = [...document.querySelectorAll<HTMLElement>("aside button")].find(
      (el) =>
        el.textContent?.includes("Code reviewer") ||
        el.getAttribute("aria-label") === "New chat with Code reviewer",
    )!;
    await choose(companion);
    expect(document.activeElement).toBe(composer());
    expect(composer()?.selectionStart).toBe(11);
  });
});

describe("Compact with focus in the App", () => {
  // Opens the dialog the way the native menu does.
  async function openFromMenu() {
    let menu: ((p: { command: string }) => void) | undefined;
    overrides.onMenuCommand = (fn: unknown) => {
      menu = fn as (p: { command: string }) => void;
      return () => {};
    };
    const compact = vi.fn(async () => "compacted" as const);
    await mount();
    await act(async () =>
      useChat.setState({
        activeKey: "s1",
        compact,
        sessions: { s1: session("s1"), s2: session("s2") },
      }),
    );
    await act(async () => menu!({ command: "compactFocus" }));
    await frame();
    const field = () => document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea');
    expect(field()).not.toBeNull();
    return { compact, field };
  }

  it("compacts the chat it was opened for after another chat becomes active", async () => {
    const { compact, field } = await openFromMenu();
    await act(async () => useChat.setState({ activeKey: "s2" }));
    act(() => field()!.focus());
    await act(() => userEvent.keyboard("keep the tests"));
    const button = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent === "Compact",
    );
    await act(async () => button!.click());
    expect(compact).toHaveBeenCalledExactlyOnceWith("s1", "keep the tests");
  });

  it("is busy while that chat compacts, not the active one", async () => {
    await openFromMenu();
    await act(async () =>
      useChat.setState((state) => ({
        activeKey: "s2",
        sessions: { ...state.sessions, s1: { ...state.sessions.s1!, compacting: true } },
      })),
    );
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "pi is compacting this chat.",
    );
  });

  it("closes when that chat stops running", async () => {
    const { compact } = await openFromMenu();
    await act(async () =>
      useChat.setState((state) => ({
        sessions: { ...state.sessions, s1: { ...state.sessions.s1!, appId: undefined } },
      })),
    );
    await frame();
    await frame();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(compact).not.toHaveBeenCalled();
  });
});
