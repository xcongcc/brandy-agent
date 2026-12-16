import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  workspaceTrust: vi.fn(),
  setTrust: vi.fn(async () => {}),
  deleteSession: vi.fn(async (_path: string) => {}),
  onMenuCommand: vi.fn(),
}));
vi.mock("../lib/api", () => ({ api, insideShell: true }));
const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), warning: vi.fn() }),
);
vi.mock("../lib/toast", () => ({ toast }));

import { setPlatform } from "../lib/platform";
import type { Bootstrap } from "../lib/types";
import { useChat, type ChatSession } from "../store/chat";
import type { CommandDialog } from "./commands";
import { useAppDialogs } from "./use-app-dialogs";
import { useCommandWiring, type CommandWiringInput } from "./use-command-wiring";
import { useProjectTrust } from "./use-project-trust";
import { deleteSessionFiles } from "./use-session-actions";

const initialChat = useChat.getState();
let root: Root | null = null;

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  useChat.setState(initialChat, true);
  setPlatform("");
  document.body.innerHTML = "";
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

/** Renders `hook` in a component and keeps its latest result. */
async function mountHook<T>(hook: () => T) {
  const latest = { current: null as T | null };
  function Harness() {
    latest.current = hook();
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(createElement(Harness)));
  return {
    get current() {
      return latest.current!;
    },
  };
}

const workspace = { path: "/work", lastOpened: "" };
const undecided = { path: "/work", requiresTrust: true, decision: "undecided", gitRoot: "" };

describe("useProjectTrust", () => {
  it("lets a session start without asking when nothing needs a decision", async () => {
    const trust = await mountHook(useProjectTrust);
    expect(await trust.current.ensureTrust(null)).toBe(true);
    api.workspaceTrust.mockResolvedValueOnce({ requiresTrust: false });
    expect(await trust.current.ensureTrust(workspace)).toBe(true);
    api.workspaceTrust.mockResolvedValueOnce({ requiresTrust: true, decision: "untrusted" });
    expect(await trust.current.ensureTrust(workspace)).toBe(true);
    expect(trust.current.trustOpen).toBe(false);
  });

  it("asks once and resolves with the choice", async () => {
    const trust = await mountHook(useProjectTrust);
    api.workspaceTrust.mockResolvedValue(undecided);
    let first!: Promise<boolean>;
    await act(async () => {
      first = trust.current.ensureTrust(workspace);
    });
    expect(trust.current.trustOpen).toBe(true);
    expect(trust.current.trustInfo).toEqual(undecided);
    // A second start while the dialog is open does not ask again.
    expect(await trust.current.ensureTrust(workspace)).toBe(false);
    await act(async () => trust.current.chooseTrust(true));
    expect(await first).toBe(true);
    expect(api.setTrust).toHaveBeenCalledWith("/work", "trusted");
    expect(toast.success).toHaveBeenCalledWith("Project trusted for new sessions");
    expect(trust.current.trustOpen).toBe(false);
    expect(trust.current.trustRevision).toBe(1);
  });

  it("refuses the start when the dialog is dismissed or the save fails", async () => {
    const trust = await mountHook(useProjectTrust);
    api.workspaceTrust.mockResolvedValue(undecided);
    let pending!: Promise<boolean>;
    await act(async () => {
      pending = trust.current.ensureTrust(workspace);
    });
    await act(async () => trust.current.settleTrust(false));
    expect(await pending).toBe(false);

    await act(async () => {
      pending = trust.current.ensureTrust(workspace);
    });
    api.setTrust.mockRejectedValueOnce(new Error("disk full"));
    await act(async () => trust.current.chooseTrust(true));
    expect(await pending).toBe(false);
    expect(toast.error).toHaveBeenCalledWith("disk full");
  });

  it("reviews trust for Git and runs `after` once the dialog closes", async () => {
    const trust = await mountHook(useProjectTrust);
    api.workspaceTrust.mockResolvedValue({ ...undecided, requiresTrust: false, gitRoot: "/r" });
    const after = vi.fn();
    let review!: Promise<void>;
    await act(async () => {
      review = trust.current.requestTrust("/work", after);
    });
    expect(trust.current.trustOpen).toBe(true);
    expect(after).not.toHaveBeenCalled();
    await act(async () => trust.current.chooseTrust(false));
    await review;
    expect(after).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith(
      "Project set to untrusted. brandy will not run Git here.",
    );
  });
});

describe("useAppDialogs", () => {
  it("opens the dialog each command names", async () => {
    const dialogs = await mountHook(() => useAppDialogs(null));
    const flags: Record<CommandDialog, () => boolean> = {
      palette: () => dialogs.current.paletteOpen,
      settings: () => dialogs.current.settingsOpen,
      sessionTree: () => dialogs.current.treeOpen,
      rename: () => dialogs.current.renameOpen,
      modelPicker: () => dialogs.current.modelPickerOpen,
      worktrees: () => dialogs.current.worktreeOpen,
      login: () => dialogs.current.loginOpen,
      piConfig: () => dialogs.current.piConfigOpen,
      mcp: () => dialogs.current.mcpOpen,
    };
    for (const [dialog, isOpen] of Object.entries(flags)) {
      expect(isOpen(), dialog).toBe(false);
      await act(async () => dialogs.current.open(dialog as CommandDialog));
      expect(isOpen(), dialog).toBe(true);
    }
  });

  it("opens compact focus and slim only for a session pi runs, and keeps that chat", async () => {
    const dialogs = await mountHook(() => useAppDialogs(null));
    await act(async () => dialogs.current.openCompactFocus());
    await act(async () => dialogs.current.openSlim());
    expect(toast.mock.calls).toEqual([["No live session to compact"], ["No live session to slim"]]);
    useChat.setState({
      activeKey: "s1",
      sessions: { s1: { key: "s1", appId: "app-1" } as ChatSession },
    });
    await act(async () => dialogs.current.openCompactFocus());
    await act(async () => dialogs.current.openSlim());
    useChat.setState({ activeKey: null });
    expect(dialogs.current.compactFocusKey).toBe("s1");
    expect(dialogs.current.slimKey).toBe("s1");
  });

  it("starts the confirmed pi configuration hash from the bootstrap", async () => {
    const boot = { settings: { piConfigHash: "abc" } } as Bootstrap;
    const dialogs = await mountHook(() => useAppDialogs(boot));
    expect(dialogs.current.piConfigHash).toBe("abc");
  });
});

describe("deleteSessionFiles", () => {
  it("closes live sessions, deletes each file, and reports both counts", async () => {
    const close = vi.fn(async () => {});
    useChat.setState({
      sessions: { s1: { key: "s1", path: "/a.jsonl" } as ChatSession },
      close,
    } as never);
    api.deleteSession.mockImplementation(async (path: string) => {
      if (path === "/b.jsonl") throw new Error("busy");
    });
    await deleteSessionFiles(["/a.jsonl", "/b.jsonl", "/c.jsonl"]);
    expect(close).toHaveBeenCalledWith("s1");
    expect(toast.error).toHaveBeenCalledWith("Session was not deleted.", { description: "busy" });
    expect(toast.success).toHaveBeenCalledWith("2 sessions moved to Trash");
  });
});

describe("useCommandWiring", () => {
  function input(patch: Partial<CommandWiringInput> = {}): CommandWiringInput {
    return {
      boot: { loginSupported: true } as Bootstrap,
      activeKey: null,
      open: vi.fn(),
      newChat: vi.fn(async () => {}),
      openProject: vi.fn(async () => null),
      toggleSidebar: vi.fn(),
      toggleChanges: vi.fn(),
      stop: vi.fn(),
      compact: vi.fn(async () => {}),
      compactFocus: vi.fn(),
      slimContext: vi.fn(),
      cloneBranch: vi.fn(async () => {}),
      exportHtml: vi.fn(async () => {}),
      revealSession: vi.fn(async () => {}),
      choosePalette: vi.fn(async () => {}),
      reload: vi.fn(async () => {}),
      previewTrust: vi.fn(),
      ...patch,
    };
  }
  const press = (init: KeyboardEventInit) =>
    act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { cancelable: true, ...init }));
    });

  it("runs the native menu's commands", async () => {
    let listener: ((p: { command: string }) => void) | undefined;
    api.onMenuCommand.mockImplementation((fn: typeof listener) => {
      listener = fn;
      return () => {};
    });
    const deps = input({ activeKey: "s1" });
    const close = vi.fn(async () => {});
    useChat.setState({ close } as never);
    await mountHook(() => useCommandWiring(deps));
    listener!({ command: "settings" });
    listener!({ command: "toggleChanges" });
    listener!({ command: "closeSession" });
    expect(deps.open).toHaveBeenCalledWith("settings");
    expect(deps.toggleChanges).toHaveBeenCalled();
    expect(close).toHaveBeenCalledWith("s1");
  });

  it("runs the window shortcuts and bumps find and the reply jump", async () => {
    api.onMenuCommand.mockReturnValue(() => {});
    setPlatform("linux");
    const deps = input();
    const wiring = await mountHook(() => useCommandWiring(deps));
    await press({ key: "k", ctrlKey: true });
    expect(deps.open).toHaveBeenCalledWith("palette");
    await press({ key: "f", ctrlKey: true });
    expect(wiring.current.findSignal).toBe(1);
    await press({ key: "[", ctrlKey: true });
    expect(wiring.current.replyJump).toEqual({ direction: -1 });
  });

  it("leaves Close session's key to the native menu", async () => {
    let listener: ((p: { command: string }) => void) | undefined;
    api.onMenuCommand.mockImplementation((fn: typeof listener) => {
      listener = fn;
      return () => {};
    });
    setPlatform("linux");
    const close = vi.fn(async () => {});
    useChat.setState({ close } as never);
    await mountHook(() => useCommandWiring(input({ activeKey: "s1" })));
    await press({ key: "w", ctrlKey: true });
    expect(close).not.toHaveBeenCalled();
    listener!({ command: "closeSession" });
    expect(close).toHaveBeenCalledWith("s1");
  });

  it("stops a streaming chat on Esc unless a dialog is open", async () => {
    api.onMenuCommand.mockReturnValue(() => {});
    const deps = input();
    useChat.setState({
      activeKey: "s1",
      sessions: { s1: { key: "s1", streaming: true, dialogs: [] } as unknown as ChatSession },
    });
    await mountHook(() => useCommandWiring(deps));
    const popup = document.createElement("div");
    popup.dataset.slot = "dialog-popup";
    document.body.append(popup);
    await press({ key: "Escape" });
    expect(deps.stop).not.toHaveBeenCalled();
    popup.remove();
    await press({ key: "Escape" });
    expect(deps.stop).toHaveBeenCalledTimes(1);
  });

  it("builds the palette rows once the bootstrap is read", async () => {
    api.onMenuCommand.mockReturnValue(() => {});
    const none = await mountHook(() => useCommandWiring(input({ boot: null })));
    expect(none.current.actions).toEqual([]);
    await act(async () => root!.unmount());
    const rows = await mountHook(() => useCommandWiring(input()));
    const ids = rows.current.actions.map((row) => row.id);
    expect(ids).toContain("login");
    expect(ids).not.toContain("loginTerminal");
    // insideShell: no preview rows.
    expect(ids.some((id) => id.startsWith("preview"))).toBe(false);
  });
});
