import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  /** The props AppDialogs gave each dialog that can change pi's model list. */
  const props: Record<string, Record<string, () => void>> = {};
  return {
    setCompactAt: vi.fn<(percent: number) => Promise<{ applied: number; kept: string[] }>>(),
    refreshAllModels: vi.fn<() => Promise<void>>(),
    toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
    props,
    // AppDialogs is rendered for its wiring only: every dialog is a stub,
    // and the three that can change pi's model list record their props.
    stub: () => null,
    recording: (name: string) => (given: Record<string, () => void>) => {
      props[name] = given;
      return null;
    },
  };
});
vi.mock("../lib/api", () => ({
  api: { piConfigSetCompactAt: mocks.setCompactAt },
  insideShell: true,
}));
vi.mock("../lib/toast", () => ({ toast: mocks.toast }));
vi.mock("../store/chat", () => ({
  useChat: { getState: () => ({ refreshAllModels: mocks.refreshAllModels }) },
}));
vi.mock("./use-session-actions", () => ({ deleteSessionFiles: vi.fn() }));

vi.mock("../components/CommandPalette", () => ({ CommandPalette: mocks.stub }));
vi.mock("../components/CompactFocusDialog", () => ({ SessionCompactFocusDialog: mocks.stub }));
vi.mock("../components/CompanionDialog", () => ({ CompanionDialog: mocks.stub }));
vi.mock("../components/ConfirmDialog", () => ({ ConfirmDialog: mocks.stub }));
vi.mock("../components/DeleteMessageDialog", () => ({ DeleteMessageDialog: mocks.stub }));
vi.mock("../components/MCPDialog", () => ({ MCPDialog: mocks.stub }));
vi.mock("../components/ModelPickerDialog", () => ({ ModelPickerDialog: mocks.stub }));
vi.mock("../components/PlanReviewDialog", () => ({ PlanReviewDialogs: mocks.stub }));
vi.mock("../components/RenameDialog", () => ({ RenameDialog: mocks.stub }));
vi.mock("../components/SessionTreeDialog", () => ({ SessionTreeDialog: mocks.stub }));
vi.mock("../components/SlimContextDialog", () => ({ SessionSlimContextDialog: mocks.stub }));
vi.mock("../components/TrustDialog", () => ({ TrustDialog: mocks.stub }));
vi.mock("../components/WorktreeDialog", () => ({ WorktreeDialog: mocks.stub }));
vi.mock("../components/SettingsDialog", () => ({ SettingsDialog: mocks.recording("settings") }));
vi.mock("../components/PiConfigDialog", () => ({ PiConfigDialog: mocks.recording("piConfig") }));
vi.mock("../components/LoginDialog", () => ({ LoginDialog: mocks.recording("login") }));

import { COMPACT_AT_STORED, useCompactAtWrites } from "../lib/compact-at";
import { AppDialogs } from "./AppDialogs";
import { modelsChanged } from "./models-changed";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.setCompactAt.mockResolvedValue({ applied: 1, kept: [] });
  mocks.refreshAllModels.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  for (const name of Object.keys(mocks.props)) delete mocks.props[name];
  useCompactAtWrites.setState({ writing: 0, kept: [] });
});

describe("modelsChanged", () => {
  it("refreshes the sessions' model lists and writes the stored threshold again", async () => {
    const order: string[] = [];
    mocks.setCompactAt.mockImplementation(async () => {
      order.push("write");
      return { applied: 2, kept: [] };
    });
    const reload = vi.fn(async () => {
      order.push("reload");
    });
    await modelsChanged(reload);
    expect(mocks.refreshAllModels).toHaveBeenCalledTimes(1);
    // Go reads the stored percent itself; the page sends none of its own.
    expect(mocks.setCompactAt.mock.calls).toEqual([[COMPACT_AT_STORED]]);
    // The settings are read after the write, so they hold its record.
    expect(order).toEqual(["write", "reload"]);
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it("holds the setting's controls while it writes and replaces the kept models", async () => {
    useCompactAtWrites.setState({ kept: ["lab/old"] });
    let finish: (result: { applied: number; kept: string[] }) => void = () => {};
    const pending = new Promise<{ applied: number; kept: string[] }>((resolve) => {
      finish = resolve;
    });
    mocks.setCompactAt.mockReturnValue(pending);
    const done = modelsChanged(async () => {});
    expect(useCompactAtWrites.getState().writing).toBe(1);
    finish({ applied: 3, kept: [] });
    await done;
    expect(useCompactAtWrites.getState()).toEqual({ writing: 0, kept: [] });
  });

  it("reports a threshold that could not be written, apart from the action", async () => {
    mocks.setCompactAt.mockRejectedValue(new Error("pi --list-models: exit status 1"));
    const reload = vi.fn(async () => {});
    await modelsChanged(reload);
    expect(mocks.toast.error.mock.calls).toEqual([
      [
        "The compaction threshold was not updated for the current models: pi --list-models: exit status 1",
      ],
    ]);
    expect(reload).not.toHaveBeenCalled();
    expect(mocks.refreshAllModels).toHaveBeenCalledTimes(1);
    expect(useCompactAtWrites.getState().writing).toBe(0);
  });

  it("does not fail when a session cannot refresh its models", async () => {
    mocks.refreshAllModels.mockRejectedValue(new Error("session closed"));
    await modelsChanged(async () => {});
    expect(mocks.setCompactAt.mock.calls).toEqual([[COMPACT_AT_STORED]]);
  });
});

describe("AppDialogs", () => {
  let root: Root;
  const load = vi.fn(async () => {});

  async function mount() {
    const noop = () => {};
    const props = {
      dialogs: {
        paletteOpen: false,
        setPaletteOpen: noop,
        companionEditor: null,
        setCompanionEditor: noop,
        settingsOpen: false,
        setSettingsOpen: noop,
        mcpOpen: false,
        setMCPOpen: noop,
        piConfigOpen: false,
        setPiConfigOpen: noop,
        piConfigHash: "",
        setPiConfigHash: noop,
        worktreeOpen: false,
        setWorktreeOpen: noop,
        treeOpen: false,
        setTreeOpen: noop,
        renameOpen: false,
        setRenameOpen: noop,
        compactFocusKey: null,
        closeCompactFocus: noop,
        slimKey: null,
        closeSlim: noop,
        modelPickerOpen: false,
        setModelPickerOpen: noop,
        loginOpen: true,
        setLoginOpen: noop,
        deleteTargets: [],
        setDeleteTargets: noop,
        deleting: false,
        setDeleting: noop,
        messageDelete: null,
        setMessageDelete: noop,
        deletingMessage: false,
        confirmDelete: noop,
        planReviews: [],
        planReviewOpenChange: noop,
        planReviewGone: noop,
      },
      boot: { loginSupported: true, settings: { compactAt: 70, codeFontSize: 13 } },
      theme: "system",
      colorPalette: "amber",
      chooseTheme: async () => {},
      choosePalette: async () => {},
      load,
      workspace: undefined,
      project: "",
      active: null,
      actions: [],
      session: {},
      trust: {
        trustInfo: null,
        trustOpen: false,
        trustRevision: 0,
        settleTrust: noop,
        chooseTrust: async () => {},
        requestTrust: async () => {},
      },
      refreshProjectSessions: async () => {},
      refreshCompanions: async () => {},
    } as unknown as Parameters<typeof AppDialogs>[0];
    root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(createElement(AppDialogs, props));
    });
    // The login dialog is loaded lazily.
    await act(async () => {
      await vi.waitFor(() => expect("login" in mocks.props).toBe(true));
    });
  }

  /** Runs one of the recorded callbacks and waits for what it started. */
  async function fire(dialog: string, callback: string) {
    await act(async () => {
      mocks.props[dialog]![callback]!();
      await new Promise((resolve) => setImmediate(resolve));
    });
  }

  afterEach(() => {
    act(() => root.unmount());
    load.mockClear();
  });

  it.each([
    { after: "a provider saved or removed in Settings", dialog: "settings", loads: 1 },
    { after: "a provider saved or removed in Pi configuration", dialog: "piConfig", loads: 1 },
    // A finished sign-in also reads the bootstrap at once.
    { after: "a finished sign-in", dialog: "login", loads: 2 },
  ])("writes the threshold again after $after", async ({ dialog, loads }) => {
    await mount();
    await fire(dialog, dialog === "login" ? "onDone" : "onProvidersChanged");
    expect(mocks.setCompactAt.mock.calls).toEqual([[COMPACT_AT_STORED]]);
    expect(mocks.refreshAllModels).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(loads);
  });
});
