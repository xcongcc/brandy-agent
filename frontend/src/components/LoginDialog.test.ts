import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Exit, Output } from "../mygo";
import { LoginDialog } from "./LoginDialog";

const auth = vi.hoisted(() => ({
  output: new Set<(o: Output) => void>(),
  exit: new Set<(o: Exit) => void>(),
  writes: [] as string[],
  terminals: 0,
  start: undefined as ((info: { id: string; provider: string }) => void) | undefined,
  cancel: [] as string[],
  toast: { success: [] as unknown[], error: [] as unknown[] },
}));

vi.mock("../lib/api", () => ({
  api: {
    piConfigModels: async () => [],
    piConfigInspect: async () => ({ providers: [] }),
    openExternal: async () => {},
    startAuth: (_provider: string, _apiKey: boolean) =>
      new Promise<{ id: string; provider: string }>((resolve) => {
        auth.start = resolve;
      }),
    authCancel: async (id: string) => {
      auth.cancel.push(id);
    },
    authWrite: async () => {},
    authResize: async () => {},
    onAuthOutput: (listener: (o: Output) => void) => {
      auth.output.add(listener);
      return () => auth.output.delete(listener);
    },
    onAuthExit: (listener: (o: Exit) => void) => {
      auth.exit.add(listener);
      return () => auth.exit.delete(listener);
    },
  },
}));

vi.mock("../lib/toast", () => ({
  toast: {
    success: (message: unknown) => auth.toast.success.push(message),
    error: (message: unknown) => auth.toast.error.push(message),
  },
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    constructor() {
      auth.terminals++;
    }
    loadAddon() {}
    open() {}
    focus() {}
    write(data: string) {
      auth.writes.push(data);
    }
    onData() {
      return { dispose() {} };
    }
    onResize() {
      return { dispose() {} };
    }
    dispose() {}
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));

beforeEach(() => {
  auth.output.clear();
  auth.exit.clear();
  auth.writes.length = 0;
  auth.terminals = 0;
  auth.start = undefined;
  auth.cancel.length = 0;
  auth.toast.success.length = 0;
  auth.toast.error.length = 0;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function emitOutput(id: string, data: string) {
  for (const listener of auth.output) listener({ id, data });
}

function emitExit(id: string, code: number, error?: string) {
  for (const listener of auth.exit) listener({ id, code, error });
}

async function withDialog(
  check: (ui: {
    setOpen: (open: boolean) => void;
    onDone: ReturnType<typeof vi.fn>;
    clickStart: () => Promise<void>;
    resolveStart: (id: string) => Promise<void>;
    text: () => string;
  }) => Promise<void>,
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const onDone = vi.fn();
  let setOpen: (open: boolean) => void = () => {};
  function Harness() {
    const [open, setOpenState] = useState(true);
    setOpen = setOpenState;
    return createElement(LoginDialog, {
      open,
      onOpenChange: setOpenState,
      onDone,
      codeFontSize: 13,
    });
  }
  const flush = () => act(async () => {});
  try {
    await act(async () => root.render(createElement(Harness)));
    await check({
      setOpen: (open) => act(() => setOpen(open)),
      onDone,
      clickStart: async () => {
        const button = [...document.body.querySelectorAll("button")].find(
          (b) => b.textContent === "Start sign-in",
        );
        if (!button) throw new Error("Start sign-in button not found");
        await act(async () => button.click());
        if (!auth.start) throw new Error("startAuth was not called");
      },
      resolveStart: async (id) => {
        const resolve = auth.start;
        if (!resolve) throw new Error("startAuth is not in flight");
        auth.start = undefined;
        await act(async () => resolve({ id, provider: "anthropic" }));
        await flush();
      },
      text: () => document.body.textContent ?? "",
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
}

it("shows events that arrive before startAuth resolves exactly once", () =>
  withDialog(async ({ clickStart, resolveStart, onDone, text }) => {
    await clickStart();
    act(() => {
      emitOutput("other", "someone else's prompt");
      emitOutput("login-a", "Login prompt\r\n");
      emitExit("other", 0);
      emitExit("login-a", 1, "provider rejected the key");
    });
    expect(auth.writes).toEqual([]);

    await resolveStart("login-a");

    expect(auth.terminals).toBe(1);
    expect(auth.writes).toEqual(["Login prompt\r\n"]);
    expect(auth.toast.error).toEqual(["provider rejected the key"]);
    expect(auth.toast.success).toEqual([]);
    expect(onDone).not.toHaveBeenCalled();
    expect(text()).toContain("The login did not complete.");

    act(() => {
      emitOutput("other", "late output from another login");
      emitExit("other", 0);
    });
    expect(auth.writes).toEqual(["Login prompt\r\n"]);
    expect(auth.toast.success).toEqual([]);
    expect(auth.toast.error).toHaveLength(1);
  }));

it("finishes once when a successful exit arrives before the id", () =>
  withDialog(async ({ clickStart, resolveStart, onDone, text }) => {
    await clickStart();
    act(() => {
      emitOutput("login-a", "Signed in\r\n");
      emitExit("login-a", 0);
    });
    await resolveStart("login-a");

    expect(auth.writes).toEqual(["Signed in\r\n"]);
    expect(auth.toast.success).toHaveLength(1);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(text()).toContain("Finished. You can close this window.");
  }));

it("leaves no output when the dialog closes while startAuth is in flight", () =>
  withDialog(async ({ setOpen, clickStart, resolveStart }) => {
    await clickStart();
    act(() => emitOutput("login-a", "secret prompt"));
    setOpen(false);
    await resolveStart("login-a");

    expect(auth.cancel).toEqual(["login-a"]);
    expect(auth.terminals).toBe(0);
    expect(auth.writes).toEqual([]);

    setOpen(true);
    await clickStart();
    act(() => emitOutput("login-a", "stale output"));
    await resolveStart("login-b");
    act(() => emitOutput("login-b", "fresh prompt"));

    expect(auth.writes).toEqual(["fresh prompt"]);
    expect(auth.toast.error).toEqual([]);
  }));
