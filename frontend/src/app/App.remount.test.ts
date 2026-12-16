import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { installCrashProbe } from "../lib/crash-switch";
import { mockBootstrap } from "../lib/mock";
import { toast } from "../lib/toast";
import { useChat } from "../store/chat";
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
let consoleError: ReturnType<typeof vi.spyOn>;

// jsdom has no layout observers or media queries.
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
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  overrides.bootstrap = async () => ({
    ...mockBootstrap(),
    settingsRecovery: { backup: "/data/settings.json.corrupt-1", reason: "parse" },
  });
  overrides.listSessions = async () => [];
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  installCrashProbe(null);
  document.body.innerHTML = "";
  consoleError.mockRestore();
  vi.unstubAllGlobals();
});

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === name,
  );
  if (!found) throw new Error(`missing button ${name}`);
  return found;
}

describe("App after the root fallback's Try again", () => {
  it("does not repeat the settings notice and keeps the new-chat draft", async () => {
    let armed = false;
    installCrashProbe({
      check: (region) => {
        if (armed && region === "root") throw new Error("App failed");
      },
      reset: () => {
        armed = false;
      },
    });
    const container = document.createElement("div");
    document.body.append(container);
    await act(async () => {
      root = renderRoot(container);
    });
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(consoleError).not.toHaveBeenCalled();

    act(() => useChat.getState().setBlankDraft({ text: "unsent idea", attachments: [] }));
    armed = true;
    // Any store change the App reads renders it again.
    await act(async () => useChat.setState({ blankMode: "auto" }));
    expect(container.textContent).toContain("brandy hit an interface error");

    await act(async () => button("Try again").click());
    expect(container.textContent).not.toContain("brandy hit an interface error");
    expect(container.querySelector("textarea")?.value).toBe("unsent idea");
    expect(toast.warning).toHaveBeenCalledTimes(1);
  });
});

describe("find in chat", () => {
  it("opens with Mod+F, and its Esc closes it without stopping the run", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    await act(async () => {
      root = renderRoot(container);
    });
    const stop = vi.fn(async () => {});
    await act(async () =>
      useChat.setState({
        activeKey: "s1",
        stop,
        sessions: {
          s1: {
            key: "s1",
            appId: "app-1",
            cwd: "/work",
            name: "Chat",
            firstMessage: "hello needle",
            entries: [
              {
                id: "u1",
                type: "message",
                role: "user",
                message: { role: "user", content: "hello needle" },
              },
            ],
            live: null,
            runs: {},
            streaming: true,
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
          },
        },
      }),
    );
    const press = async (init: KeyboardEventInit) => {
      const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      await act(async () => (document.activeElement ?? document.body).dispatchEvent(event));
      return event;
    };

    // mockBootstrap reports macOS, so Mod is Command.
    const open = await press({ key: "f", metaKey: true });
    expect(open.defaultPrevented).toBe(true);
    const input = document.querySelector('input[aria-label="Find in chat"]');
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);

    await press({ key: "Escape" });
    expect(document.querySelector('input[aria-label="Find in chat"]')).toBeNull();
    expect(stop).not.toHaveBeenCalled();
  });
});

describe("window shortcuts", () => {
  const palette = () =>
    document.querySelector('input[aria-label="Search commands, sessions, and settings…"]');

  async function pressInComposer(platform: string, init: KeyboardEventInit) {
    overrides.bootstrap = async () => ({ ...mockBootstrap(), platform });
    const container = document.createElement("div");
    document.body.append(container);
    await act(async () => {
      root = renderRoot(container);
    });
    const composer = container.querySelector("textarea")!;
    composer.focus();
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    await act(async () => composer.dispatchEvent(event));
    return event;
  }

  it("leaves Ctrl+K in the composer to macOS text editing", async () => {
    const event = await pressInComposer("darwin", { key: "k", ctrlKey: true });
    expect(event.defaultPrevented).toBe(false);
    expect(palette()).toBeNull();
  });

  it("opens the palette with Command+K on macOS", async () => {
    const event = await pressInComposer("darwin", { key: "k", metaKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(palette()).not.toBeNull();
  });

  it("opens the palette with Ctrl+K on Linux but not with AltGr+K", async () => {
    const altGr = await pressInComposer("linux", { key: "k", ctrlKey: true, altKey: true });
    expect(altGr.defaultPrevented).toBe(false);
    expect(palette()).toBeNull();
    const event = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => document.activeElement!.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(palette()).not.toBeNull();
  });
});

describe("palette rows that act behind the palette", () => {
  async function renderChat() {
    const container = document.createElement("div");
    document.body.append(container);
    await act(async () => {
      root = renderRoot(container);
    });
    await act(async () =>
      useChat.setState({
        activeKey: "s1",
        sessions: {
          s1: {
            key: "s1",
            appId: "app-1",
            cwd: "/work",
            name: "Chat",
            firstMessage: "hello",
            entries: [
              {
                id: "u1",
                type: "message",
                role: "user",
                message: { role: "user", content: "hello" },
              },
            ],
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
          },
        },
      }),
    );
  }

  const press = async (init: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    await act(async () => (document.activeElement ?? document.body).dispatchEvent(event));
  };
  // The palette runs these rows once it has closed: after its close and a task.
  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

  /** Opens the palette with Command+K (mockBootstrap reports macOS) and runs the row. */
  async function runRow(label: string) {
    await press({ key: "k", metaKey: true });
    const option = [...document.querySelectorAll('[role="option"]')].find((row) =>
      row.textContent?.includes(label),
    ) as HTMLElement | undefined;
    if (!option) throw new Error(`missing palette row ${label}`);
    await act(async () => option.click());
    await settle();
  }

  const findInput = () => document.querySelector('input[aria-label="Find in chat"]');
  const announced = () => document.querySelector("[data-session-announcer]")?.textContent ?? "";

  it("opens find and jumps to a reply from the palette alone", async () => {
    await renderChat();
    await runRow("Find in chat…");
    expect(findInput()).not.toBeNull();
    expect(document.activeElement).toBe(findInput());

    await runRow("Previous reply");
    expect(announced()).toBe("No earlier replies");
  });

  it("does neither behind another modal dialog", async () => {
    await renderChat();
    await press({ key: ",", metaKey: true });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();

    await runRow("Find in chat…");
    expect(findInput()).toBeNull();
    await runRow("Previous reply");
    expect(announced()).toBe("");
  });
});
