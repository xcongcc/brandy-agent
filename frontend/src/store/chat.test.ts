import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Cursor, Entry, Event, SessionInfo } from "../mygo";
import { setLocale } from "../lib/i18n";
import { composerPermission } from "../lib/permission-mode";
import { sessionTitle } from "../lib/session-title";
import {
  chatSession,
  countingEntries,
  longHistory,
  toolEnd,
  toolStart,
  toolUpdate,
} from "../lib/test-transcript";
import { toast } from "../lib/toast";
import { discardDraft, useChat } from "./chat";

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

function entry(id: string): Entry {
  return {
    id,
    type: "message",
    role: "user",
    message: { role: "user", content: id, timestamp: 1 },
  };
}

function cursor(before: string): Cursor {
  return { before, offset: before.charCodeAt(0), header: "h" };
}

function ids(entries: Entry[]): string[] {
  return entries.map((e) => e.id);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** A started session with a file, these loaded entries, and a cursor before them. */
async function pagedSession(id: string, loaded: string[], earlier?: Cursor) {
  mocks.startSession.mockResolvedValue(info(id));
  await useChat.getState().startNew({ cwd: "/work" });
  useChat.setState((state) => ({
    sessions: {
      ...state.sessions,
      [id]: {
        ...state.sessions[id]!,
        path: `/sessions/${id}.jsonl`,
        entries: loaded.map(entry),
        earlier,
      },
    },
  }));
}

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

function statusEvent(sessionId: string, statusText: string): Event {
  return {
    sessionId,
    kind: "extension-ui",
    raw: {
      type: "extension_ui_request",
      id: `status-${statusText}`,
      method: "setStatus",
      statusKey: "probe",
      statusText,
    },
  };
}

// The early-event buffer depends on module state (starts in flight), so each
// test must settle its starts. With none pending, unknown ids are not buffered.
afterEach(() => {
  useChat.setState({ orphan: {} });
  useChat.getState().applyEvent(statusEvent("after-each-probe", "x"));
  expect(useChat.getState().orphan).toEqual({});
});

describe("explicit model selection", () => {
  const model = {
    provider: "other",
    id: "shared-id",
    name: "Model",
    api: "test",
    contextWindow: 1000,
    maxTokens: 100,
    reasoning: true,
    input: ["text"],
  };

  it("remembers the confirmed pair only after explicit selection", async () => {
    mocks.startSession.mockResolvedValue({ ...info("a"), model });
    await useChat.getState().startNew({ cwd: "/work" });
    expect(mocks.piConfigSetDefaultModel).not.toHaveBeenCalled();
    const reply = deferred<typeof model>();
    mocks.setModel.mockReturnValue(reply.promise);
    const choice = useChat.getState().chooseModel("a", model);
    expect(mocks.piConfigSetDefaultModel).not.toHaveBeenCalled();
    reply.resolve(model);
    await choice;
    expect(mocks.piConfigSetDefaultModel).toHaveBeenCalledExactlyOnceWith("other", "shared-id");
    await useChat.getState().chooseThinking("a", "high");
    expect(mocks.piConfigSetDefaultModel).toHaveBeenCalledOnce();
  });

  it("does not remember a rejected selection", async () => {
    await pagedSession("a", []);
    mocks.setModel.mockRejectedValue(new Error("unavailable"));
    await expect(useChat.getState().chooseModel("a", model)).rejects.toThrow("unavailable");
    expect(mocks.piConfigSetDefaultModel).not.toHaveBeenCalled();
  });

  it("does not remember a different provider with the same model ID", async () => {
    await pagedSession("a", []);
    const returned = { ...model, provider: "different" };
    mocks.setModel.mockResolvedValue(returned);
    await useChat.getState().chooseModel("a", model);
    expect(mocks.piConfigSetDefaultModel).not.toHaveBeenCalled();
    expect(useChat.getState().sessions.a?.model).toEqual(returned);
    expect(toast.error).toHaveBeenCalledWith("Could not remember the default model", {
      description: "The selected model was not confirmed",
    });
  });

  it("keeps the applied model and refreshes thinking levels on save failure", async () => {
    await pagedSession("a", []);
    mocks.setModel.mockResolvedValue(model);
    mocks.piConfigSetDefaultModel.mockRejectedValue(new Error("read-only"));
    mocks.getThinkingLevels.mockResolvedValue(["high"]);
    await useChat.getState().chooseModel("a", model);
    expect(useChat.getState().sessions.a?.model).toEqual(model);
    expect(useChat.getState().sessions.a?.thinkingLevels).toEqual(["high"]);
    expect(toast.error).toHaveBeenCalledWith("Could not remember the default model", {
      description: "read-only",
    });
  });

  it("reloads live models via refreshModels and updates matching active model metadata", async () => {
    mocks.startSession.mockResolvedValue({ ...info("r1"), model });
    await useChat.getState().startNew({ cwd: "/work" });
    const updated = { ...model, name: "Shared Updated", reasoning: true, input: ["text", "image"] };
    const added = { ...model, id: "added-id", name: "Added" };
    mocks.refreshModels.mockResolvedValue([updated, added]);
    mocks.getThinkingLevels.mockResolvedValue(["off", "high"]);

    await useChat.getState().refreshModels("r1");

    expect(mocks.refreshModels).toHaveBeenCalledExactlyOnceWith("r1");
    expect(mocks.getModels).toHaveBeenCalledTimes(1);
    expect(useChat.getState().sessions.r1).toMatchObject({
      model: updated,
      models: [updated, added],
      thinkingLevels: ["off", "high"],
    });
  });

  it("keeps existing models and rejects when refreshModels fails", async () => {
    mocks.getModels.mockResolvedValue([model]);
    mocks.startSession.mockResolvedValue({ ...info("r2"), model });
    await useChat.getState().startNew({ cwd: "/work" });
    mocks.refreshModels.mockRejectedValue(new Error("reload failed"));

    await expect(useChat.getState().refreshModels("r2")).rejects.toThrow("reload failed");
    expect(useChat.getState().sessions.r2?.models).toEqual([model]);
  });

  it("drops stale concurrent refreshModels results", async () => {
    await pagedSession("r3", []);
    const first = deferred<(typeof model)[]>();
    const second = deferred<(typeof model)[]>();
    mocks.refreshModels.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    mocks.getThinkingLevels.mockResolvedValue(["low"]);

    const p1 = useChat.getState().refreshModels("r3");
    const p2 = useChat.getState().refreshModels("r3");
    const fresh = { ...model, id: "fresh", name: "Fresh" };
    second.resolve([fresh]);
    await p2;
    first.resolve([{ ...model, id: "stale", name: "Stale" }]);
    await p1;

    expect(useChat.getState().sessions.r3?.models).toEqual([fresh]);
  });

  it("refreshAllModels refreshes only ready non-replacement sessions and isolates errors", async () => {
    mocks.startSession.mockResolvedValue(info("ready-1"));
    await useChat.getState().startNew({ cwd: "/work" });
    mocks.startSession.mockResolvedValue(info("ready-2"));
    await useChat.getState().startNew({ cwd: "/work" });
    useChat.setState((state) => ({
      sessions: {
        ...state.sessions,
        loading: {
          ...state.sessions["ready-1"]!,
          key: "loading",
          appId: "loading",
          status: "loading",
        },
        exited: { ...state.sessions["ready-1"]!, key: "exited", appId: "exited", status: "exited" },
        replacing: {
          ...state.sessions["ready-1"]!,
          key: "replacing",
          appId: "replacing",
          replacement: { companionId: "c1" },
        },
      },
    }));
    const fresh = { ...model, id: "new-m", name: "New M" };
    mocks.refreshModels.mockImplementation(async (id: string) => {
      if (id === "ready-1") throw new Error("busy");
      return [fresh];
    });

    await useChat.getState().refreshAllModels();

    expect(mocks.refreshModels).toHaveBeenCalledTimes(2);
    expect(mocks.refreshModels).toHaveBeenCalledWith("ready-1");
    expect(mocks.refreshModels).toHaveBeenCalledWith("ready-2");
    expect(useChat.getState().sessions["ready-2"]?.models).toEqual([fresh]);
  });
});

describe("turning thinking off", () => {
  const custom = {
    provider: "custom",
    id: "qwen3",
    name: "Qwen3",
    api: "openai-completions",
    contextWindow: 1000,
    maxTokens: 100,
    reasoning: true,
    input: ["text"],
  };

  async function started(model: typeof custom) {
    mocks.startSession.mockResolvedValue({ ...info("t"), model });
    await useChat.getState().startNew({ cwd: "/work" });
  }

  it("records how to turn thinking off, reloads the models, then sets off", async () => {
    await started(custom);
    mocks.prepareThinkingOff.mockResolvedValue({ status: "configured", format: "qwen" });
    mocks.refreshModels.mockResolvedValue([custom]);
    await useChat.getState().chooseThinking("t", "off");
    expect(mocks.prepareThinkingOff).toHaveBeenCalledExactlyOnceWith("custom", "qwen3");
    expect(mocks.refreshModels.mock.calls[0]).toEqual(["t"]);
    expect(mocks.refreshModels.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setThinking.mock.invocationCallOrder[0]!,
    );
    expect(mocks.setThinking).toHaveBeenCalledExactlyOnceWith("t", "off");
    expect(useChat.getState().sessions.t?.thinking).toBe("off");
  });

  it("reloads the models of the other open sessions after a write", async () => {
    mocks.startSession.mockResolvedValueOnce({ ...info("other"), model: custom });
    await useChat.getState().startNew({ cwd: "/work" });
    await started(custom);
    mocks.prepareThinkingOff.mockResolvedValue({ status: "configured", format: "qwen" });
    await useChat.getState().chooseThinking("t", "off");
    await vi.waitFor(() => expect(mocks.refreshModels).toHaveBeenCalledWith("other"));
  });

  it("sets off without a reload when nothing changed", async () => {
    await started(custom);
    mocks.prepareThinkingOff.mockResolvedValue({ status: "ready" });
    await useChat.getState().chooseThinking("t", "off");
    expect(mocks.refreshModels).not.toHaveBeenCalled();
    expect(mocks.setThinking).toHaveBeenCalledExactlyOnceWith("t", "off");
  });

  it("reloads the models and keeps the level when the model can't turn thinking off", async () => {
    await started(custom);
    mocks.prepareThinkingOff.mockResolvedValue({ status: "unsupported" });
    mocks.getThinkingLevels.mockResolvedValue(["low", "high"]);
    await useChat.getState().chooseThinking("t", "off");
    expect(mocks.refreshModels).toHaveBeenCalledWith("t");
    expect(mocks.setThinking).not.toHaveBeenCalled();
    expect(useChat.getState().sessions.t?.thinkingLevels).toEqual(["low", "high"]);
    expect(toast.warning).toHaveBeenCalledWith("This model can't turn thinking off", {
      description: "It kept thinking whatever brandy asked, so Off is no longer offered for it.",
    });
  });

  it("reports a failed check and does not set off", async () => {
    await started(custom);
    mocks.prepareThinkingOff.mockResolvedValue({
      status: "problem",
      problem: "unauthorized",
      httpStatus: 401,
      detail: "bad key",
    });
    await useChat.getState().chooseThinking("t", "off");
    expect(mocks.setThinking).not.toHaveBeenCalled();
    expect(mocks.refreshModels).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("Couldn't check how to turn thinking off", {
      description: "The provider rejected the key (HTTP 401). bad key",
    });
  });

  it("checks only off on an OpenAI-compatible reasoning model", async () => {
    await started({ ...custom, api: "anthropic-messages" });
    await useChat.getState().chooseThinking("t", "off");
    await useChat.getState().chooseThinking("t", "high");
    expect(mocks.prepareThinkingOff).not.toHaveBeenCalled();
    expect(mocks.setThinking).toHaveBeenCalledTimes(2);
  });
});

describe("chat store", () => {
  it("keeps the new-chat draft and mode outside React", () => {
    const attachment = {
      id: "a1",
      kind: "text" as const,
      name: "notes.txt",
      mimeType: "text/plain",
      text: "notes",
      size: 5,
    };
    const { setBlankDraft, setBlankMode } = useChat.getState();
    setBlankDraft({ text: "draft before the first send", attachments: [] });
    setBlankDraft((current) => ({ ...current, attachments: [attachment] }));
    setBlankMode("allow");
    expect(useChat.getState().blankDraft).toEqual({
      text: "draft before the first send",
      attachments: [attachment],
    });
    expect(useChat.getState().blankMode).toBe("allow");
    useChat.setState({ blankDraft: { text: "", attachments: [] }, blankMode: undefined });
  });

  it("starts a new session in the mode chosen on the blank composer", async () => {
    mocks.startSession.mockResolvedValueOnce(info("full-new"));
    await useChat.getState().startNew({ cwd: "/work", draft: "hi", permissionMode: "allow" });
    expect(mocks.startSession).toHaveBeenCalledExactlyOnceWith({
      cwd: "/work",
      companionId: undefined,
      permissionMode: "allow",
    });
    expect(mocks.startSession.mock.calls[0]?.[0]).toHaveProperty("permissionMode", "allow");
  });

  it("shows the requested mode while a new chat starts", async () => {
    let resolve!: (value: SessionInfo) => void;
    mocks.startSession.mockReturnValueOnce(new Promise<SessionInfo>((r) => (resolve = r)));
    const started = useChat.getState().startNew({ cwd: "/work", permissionMode: "allow" });
    try {
      const { sessions, activeKey } = useChat.getState();
      const loading = sessions[activeKey!]!;
      expect(loading.status).toBe("loading");
      expect(
        composerPermission({
          session: loading,
          guard: { active: true, detected: [], force: false },
          defaultPolicy: "smart",
        }).mode,
      ).toBe("allow");
    } finally {
      resolve(info("full-loading"));
      await started;
    }
  });

  it("approves a plan reply through the bridge command", async () => {
    mocks.startSession.mockResolvedValueOnce(info("plan-live"));
    const key = await useChat.getState().startNew({ cwd: "/work" });
    mocks.prompt.mockResolvedValue({ disposition: "handled" });
    await useChat.getState().approvePlan(key!, "a1b2c3");
    expect(mocks.prompt.mock.calls).toEqual([
      [{ sessionId: "plan-live", message: "/brandy-agent-plan approve a1b2c3" }],
    ]);
  });

  describe("plan review", () => {
    const current = {
      provider: "p",
      id: "plan-model",
      name: "Plan model",
      api: "test",
      contextWindow: 1000,
      maxTokens: 100,
      reasoning: false,
      input: ["text"],
    };
    const impl = { ...current, id: "impl-model", name: "Implementation model" };

    const reviewed = async () => {
      mocks.startSession.mockResolvedValueOnce({ ...info("review-live"), model: current });
      mocks.getModels.mockResolvedValue([current, impl]);
      const key = (await useChat.getState().startNew({ cwd: "/work" }))!;
      await vi.waitFor(() => expect(useChat.getState().sessions[key]?.models).toHaveLength(2));
      mocks.prompt.mockResolvedValue({ disposition: "handled" });
      return key;
    };

    it("sends the edited plan and notes with the approval", async () => {
      const key = await reviewed();
      await useChat.getState().approvePlan(key, "a1", { plan: 'Do "x"\nthen y', notes: "n" });
      expect(mocks.setModel).not.toHaveBeenCalled();
      expect(mocks.prompt.mock.calls).toEqual([
        [
          {
            sessionId: "review-live",
            message: `/brandy-agent-plan approve a1 ${JSON.stringify({ plan: 'Do "x"\nthen y', notes: "n" })}`,
          },
        ],
      ]);
    });

    it("approves as before with an empty review or the current model", async () => {
      const key = await reviewed();
      await useChat.getState().approvePlan(key, "a1", {});
      await useChat.getState().approvePlan(key, "a1", { model: current });
      expect(mocks.setModel).not.toHaveBeenCalled();
      expect(mocks.prompt.mock.calls).toEqual([
        [{ sessionId: "review-live", message: "/brandy-agent-plan approve a1" }],
        [{ sessionId: "review-live", message: "/brandy-agent-plan approve a1" }],
      ]);
    });

    it("switches the model as the picker does before approving", async () => {
      const key = await reviewed();
      const order: string[] = [];
      mocks.setModel.mockImplementation(async () => {
        order.push("set_model");
        return impl;
      });
      mocks.prompt.mockImplementation(async () => {
        order.push("prompt");
        return { disposition: "handled" };
      });
      await useChat.getState().approvePlan(key, "a1", { model: impl });
      expect(order).toEqual(["set_model", "prompt"]);
      expect(mocks.setModel).toHaveBeenCalledExactlyOnceWith("review-live", "p", "impl-model");
      expect(mocks.piConfigSetDefaultModel).toHaveBeenCalledExactlyOnceWith("p", "impl-model");
      expect(useChat.getState().sessions[key]?.model).toEqual(impl);
    });

    it("approves nothing when the model cannot be switched", async () => {
      const key = await reviewed();
      mocks.setModel.mockRejectedValueOnce(new Error("Model not found: p/impl-model"));
      await expect(useChat.getState().approvePlan(key, "a1", { model: impl })).rejects.toThrow(
        "Model not found: p/impl-model",
      );
      // pi switched to another model than the one chosen.
      mocks.setModel.mockResolvedValueOnce(current);
      await expect(useChat.getState().approvePlan(key, "a1", { model: impl })).rejects.toThrow(
        "The selected model was not confirmed",
      );
      // The dialog reports the error; the picker's toast does not repeat it.
      expect(toast.error).not.toHaveBeenCalled();
      expect(mocks.piConfigSetDefaultModel).not.toHaveBeenCalled();
      expect(useChat.getState().sessions[key]?.model).toEqual(current);
      // A model the session does not list.
      await expect(
        useChat.getState().approvePlan(key, "a1", { model: { provider: "p", id: "gone" } }),
      ).rejects.toThrow("The selected model is not available");
      expect(mocks.setModel).toHaveBeenCalledTimes(2);
      expect(mocks.prompt).not.toHaveBeenCalled();
    });
  });

  it("switches a live session's permission mode through the bridge command", async () => {
    mocks.startSession.mockResolvedValueOnce(info("mode-live"));
    const key = await useChat.getState().startNew({ cwd: "/work" });
    mocks.prompt.mockResolvedValue({ disposition: "handled" });
    await useChat.getState().setPermissionMode(key!, "allow");
    await useChat.getState().setPermissionMode(key!, "smart");
    expect(mocks.prompt.mock.calls).toEqual([
      [{ sessionId: "mode-live", message: "/brandy-agent-permissions allow" }],
      [{ sessionId: "mode-live", message: "/brandy-agent-permissions smart" }],
    ]);
    // A provisional chat without a pi process has nothing to switch.
    useChat.setState((state) => ({
      sessions: {
        ...state.sessions,
        draft: { ...state.sessions[key!]!, key: "draft", appId: undefined },
      },
    }));
    await useChat.getState().setPermissionMode("draft", "allow");
    expect(mocks.prompt).toHaveBeenCalledTimes(2);
  });

  it("starts a companion chat without sending a user message and replays its early association", async () => {
    const roleId = "10c3f39d-a66e-4ea8-a23d-bc4cf9d15081";
    mocks.startSession.mockImplementationOnce(async () => {
      useChat.getState().applyEvent({
        sessionId: "companion-new",
        kind: "extension-ui",
        raw: {
          type: "extension_ui_request",
          id: "companion-status",
          method: "setStatus",
          statusKey: "brandy-agent:companion",
          statusText: roleId,
        },
      });
      return info("companion-new");
    });

    await useChat.getState().startNew({ cwd: "/work", companionId: roleId });

    expect(mocks.startSession).toHaveBeenCalledExactlyOnceWith({
      cwd: "/work",
      companionId: roleId,
    });
    expect(mocks.prompt).not.toHaveBeenCalled();
    const session = useChat.getState().activeSession();
    expect(session?.companionId).toBe(roleId);
    expect(session?.statuses).not.toHaveProperty("brandy-agent:companion");
    expect(session?.entries).toEqual([]);
  });

  describe("unused companion chats", () => {
    const companionId = "10c3f39d-a66e-4ea8-a23d-bc4cf9d15081";
    const request = { cwd: "/work", companionId };
    const attachment = {
      id: "reuse-file",
      kind: "text" as const,
      name: "notes.txt",
      mimeType: "text/plain",
      text: "notes",
      size: 5,
    };

    it("reselects a loading chat without returning a provisional id, then preserves its composer", async () => {
      const start = deferred<SessionInfo>();
      mocks.startSession.mockReturnValueOnce(start.promise);
      const chat = useChat.getState();
      const opening = chat.startNew(request);
      try {
        const key = useChat.getState().activeKey!;
        chat.setDraft(key, "keep me");
        chat.addAttachment(key, attachment);
        chat.setActive(null);
        expect(await chat.startNew(request)).toBeUndefined();
        expect(useChat.getState().activeKey).toBe(key);
        expect(mocks.startSession).toHaveBeenCalledTimes(1);
      } finally {
        start.resolve(info("reuse-loading"));
        await opening;
      }
      expect(await opening).toBe("reuse-loading");
      chat.setActive(null);
      expect(await chat.startNew(request)).toBe("reuse-loading");
      expect(useChat.getState().activeSession()).toMatchObject({
        key: "reuse-loading",
        draft: "keep me",
        attachments: [attachment],
      });
      expect(mocks.startSession).toHaveBeenCalledTimes(1);
    });

    it("does not reuse after valid submission starts or fails without a transcript", async () => {
      mocks.startSession
        .mockResolvedValueOnce(info("reuse-submitted"))
        .mockResolvedValueOnce(info("reuse-after-submit"));
      const chat = useChat.getState();
      await chat.startNew(request);
      await chat.send("reuse-submitted", "   ");
      expect(mocks.prompt).not.toHaveBeenCalled();
      expect(await chat.startNew(request)).toBe("reuse-submitted");
      const prompt = deferred<void>();
      // Reject through the owned promise without timing assumptions.
      mocks.prompt.mockReturnValueOnce(
        prompt.promise.then(() => {
          throw Error("failed");
        }),
      );
      chat.addAttachment("reuse-submitted", attachment);
      const sending = chat.send("reuse-submitted", "");
      try {
        expect(await chat.startNew(request)).toBe("reuse-after-submit");
      } finally {
        // Resolve a void-valued barrier instead of leaving the RPC pending.
        prompt.resolve();
        await sending;
      }
      expect(useChat.getState().sessions["reuse-submitted"]).toMatchObject({
        hasSubmitted: true,
        submitting: false,
        entries: [],
        error: "failed",
      });
      await chat.close("reuse-after-submit");
      mocks.startSession.mockResolvedValueOnce(info("reuse-after-failure"));
      expect(await chat.startNew(request)).toBe("reuse-after-failure");
    });

    it("excludes a closing chat before its close RPC completes", async () => {
      const close = deferred<void>();
      mocks.startSession
        .mockResolvedValueOnce(info("reuse-closing"))
        .mockResolvedValueOnce(info("reuse-not-closing"));
      const chat = useChat.getState();
      await chat.startNew(request);
      mocks.closeSession.mockReturnValueOnce(close.promise);
      const closing = chat.close("reuse-closing");
      try {
        expect(await chat.startNew(request)).toBe("reuse-not-closing");
      } finally {
        close.resolve();
        await closing;
      }
      expect(useChat.getState().activeKey).toBe("reuse-not-closing");
    });

    it("prefers the active eligible chat, otherwise the first in stable store order", async () => {
      const first = chatSession({ ...request, key: "first", appId: "first", streaming: false });
      const second = chatSession({ ...first, key: "second", appId: "second" });
      useChat.setState({ sessions: { first, second }, activeKey: "second" });
      const chat = useChat.getState();
      expect(await chat.startNew(request)).toBe("second");
      chat.setActive(null);
      expect(await chat.startNew(request)).toBe("first");
      expect(mocks.startSession).not.toHaveBeenCalled();
    });

    it.each([
      { cwd: "/other" },
      { companionId: "other" },
      { persisted: true },
      { entries: [entry("used")] },
      { firstMessage: "used" },
      { streaming: true },
      { replacement: {} },
      { status: "error" as const },
      { status: "exited" as const },
    ])("does not reuse an ineligible chat: %j", async (extra) => {
      useChat.setState({
        sessions: {
          candidate: chatSession({
            ...request,
            key: "candidate",
            appId: "candidate",
            streaming: false,
            ...extra,
          }),
        },
        activeKey: "candidate",
      });
      mocks.startSession.mockResolvedValueOnce(info("reuse-eligible"));
      expect(await useChat.getState().startNew(request)).toBe("reuse-eligible");
      expect(mocks.startSession).toHaveBeenCalledTimes(1);
    });

    it("retries failed starts and still creates every ordinary new chat", async () => {
      mocks.startSession
        .mockRejectedValueOnce(Error("start failed"))
        .mockResolvedValueOnce(info("reuse-retry"))
        .mockResolvedValueOnce(info("ordinary-one"))
        .mockResolvedValueOnce(info("ordinary-two"));
      const chat = useChat.getState();
      expect(await chat.startNew(request)).toBeUndefined();
      expect(await chat.startNew(request)).toBe("reuse-retry");
      expect(await chat.startNew({ cwd: "/work" })).toBe("ordinary-one");
      expect(await chat.startNew({ cwd: "/work" })).toBe("ordinary-two");
      expect(mocks.startSession).toHaveBeenCalledTimes(4);
    });
  });

  it("returns the initiating chat key even if a companion becomes active first", async () => {
    let finishOrdinary!: (value: SessionInfo) => void;
    mocks.startSession
      .mockImplementationOnce(
        () =>
          new Promise<SessionInfo>((resolve) => {
            finishOrdinary = resolve;
          }),
      )
      .mockResolvedValueOnce(info("race-companion"));

    const ordinary = useChat.getState().startNew({ cwd: "/work" });
    const companion = await useChat.getState().startNew({
      cwd: "/work",
      companionId: "10c3f39d-a66e-4ea8-a23d-bc4cf9d15081",
    });
    expect(companion).toBe("race-companion");
    finishOrdinary(info("race-ordinary"));
    expect(await ordinary).toBe("race-ordinary");
    expect(useChat.getState().activeKey).toBe(companion);
  });

  it("restores the companion from the bridge and clears it when pi switches to an ordinary session", async () => {
    const roleId = "10c3f39d-a66e-4ea8-a23d-bc4cf9d15081";
    mocks.startSession.mockResolvedValueOnce(info("companion-resume"));
    const path = "/sessions/companion-resume.jsonl";
    await useChat.getState().openSummary({ path, title: "Saved chat", cwd: "/work" });
    expect(mocks.startSession).toHaveBeenCalledExactlyOnceWith({
      path,
      cwd: "/work",
    });
    expect(useChat.getState().activeSession()?.companionId).toBeUndefined();

    const report = (statusText?: string) =>
      useChat.getState().applyEvent({
        sessionId: "companion-resume",
        kind: "extension-ui",
        raw: {
          type: "extension_ui_request",
          id: "companion-status",
          method: "setStatus",
          statusKey: "brandy-agent:companion",
          statusText,
        },
      });
    report(roleId);
    expect(useChat.getState().activeSession()?.companionId).toBe(roleId);
    report();
    expect(useChat.getState().activeSession()?.companionId).toBeUndefined();

    await useChat.getState().close("companion-resume");
    report(roleId);
    expect(useChat.getState().orphan).toEqual({});
  });

  it("commits the replacement chat path and its newly reported companion together", async () => {
    const oldRole = "10c3f39d-a66e-4ea8-a23d-bc4cf9d15081";
    const newRole = "f7e131ce-688c-46eb-b92e-71a4c66dc496";
    mocks.startSession.mockResolvedValueOnce(info("replace-chat"));
    await useChat.getState().startNew({ cwd: "/work", companionId: oldRole });
    let complete!: (value: SessionInfo) => void;
    mocks.cloneSession.mockImplementationOnce(
      () =>
        new Promise<SessionInfo>((resolve) => {
          complete = resolve;
        }),
    );
    const cloning = useChat.getState().clone("replace-chat");
    useChat.getState().applyEvent({
      sessionId: "replace-chat",
      kind: "extension-ui",
      raw: {
        type: "extension_ui_request",
        id: "clone-companion",
        method: "setStatus",
        statusKey: "brandy-agent:companion",
        statusText: newRole,
      },
    });
    expect(useChat.getState().activeSession()).toMatchObject({
      path: "/sessions/replace-chat.jsonl",
      companionId: oldRole,
      replacement: { companionId: newRole },
    });
    complete({ ...info("replace-chat"), file: "/sessions/clone.jsonl" });
    await cloning;
    expect(useChat.getState().activeSession()).toMatchObject({
      path: "/sessions/clone.jsonl",
      companionId: newRole,
      replacement: undefined,
    });

    mocks.forkSession.mockResolvedValueOnce({
      ...info("replace-chat"),
      file: "/sessions/unmarked.jsonl",
    });
    mocks.readSession.mockRejectedValueOnce(new Error("read failed"));
    await expect(useChat.getState().fork("replace-chat", "entry-a")).rejects.toThrow("read failed");
    expect(useChat.getState().activeSession()).toMatchObject({
      path: "/sessions/unmarked.jsonl",
      companionId: undefined,
      replacement: undefined,
    });
  });

  it("does not restore the old companion when pi switches but state lookup fails", async () => {
    const key = "replace-state-failed";
    const oldRole = "10c3f39d-a66e-4ea8-a23d-bc4cf9d15081";
    mocks.startSession.mockResolvedValueOnce(info(key));
    await useChat.getState().startNew({ cwd: "/work", companionId: oldRole });
    mocks.cloneSession.mockImplementationOnce(async () => {
      useChat.getState().applyEvent({
        sessionId: key,
        kind: "extension-ui",
        raw: {
          type: "extension_ui_request",
          id: "clone-unmarked",
          method: "setStatus",
          statusKey: "brandy-agent:companion",
        },
      });
      throw new Error("state lookup failed");
    });
    await expect(useChat.getState().clone(key)).rejects.toThrow("state lookup failed");
    expect(useChat.getState().activeSession()).toMatchObject({
      status: "error",
      companionId: undefined,
      appId: undefined,
      replacement: undefined,
    });
    expect(mocks.closeSession).toHaveBeenCalledWith(key);
  });

  it("ignores late companion reports after a replacement times out", async () => {
    const key = "replace-timeout";
    const roleId = "10c3f39d-a66e-4ea8-a23d-bc4cf9d15081";
    mocks.startSession.mockResolvedValueOnce(info(key));
    await useChat.getState().startNew({ cwd: "/work", companionId: roleId });
    mocks.cloneSession.mockRejectedValueOnce(new Error("timed out"));
    await expect(useChat.getState().clone(key)).rejects.toThrow("timed out");
    useChat.getState().applyEvent({
      sessionId: key,
      kind: "extension-ui",
      raw: {
        type: "extension_ui_request",
        id: "late-status",
        method: "setStatus",
        statusKey: "brandy-agent:companion",
        statusText: roleId,
      },
    });
    expect(useChat.getState().activeSession()).toMatchObject({
      status: "error",
      companionId: undefined,
      appId: undefined,
    });
    expect(useChat.getState().orphan).toEqual({});
    expect(mocks.closeSession).toHaveBeenCalledWith(key);
  });

  it("keeps the original chat and companion on an explicitly cancelled replacement", async () => {
    const key = "replace-cancelled";
    const roleId = "10c3f39d-a66e-4ea8-a23d-bc4cf9d15081";
    mocks.startSession.mockResolvedValueOnce(info(key));
    await useChat.getState().startNew({ cwd: "/work", companionId: roleId });
    mocks.cloneSession.mockResolvedValueOnce({ ...info(key), cancelled: true });
    await expect(useChat.getState().clone(key)).resolves.toBe(false);
    expect(useChat.getState().activeSession()).toMatchObject({
      status: "ready",
      companionId: roleId,
      appId: key,
      replacement: undefined,
    });
    expect(mocks.closeSession).not.toHaveBeenCalled();
  });

  it("removes a provisional companion when startup fails", async () => {
    mocks.startSession.mockRejectedValueOnce(new Error("startup failed"));
    await useChat.getState().startNew({
      cwd: "/work",
      companionId: "10c3f39d-a66e-4ea8-a23d-bc4cf9d15081",
    });
    expect(useChat.getState().activeSession()).toMatchObject({
      status: "error",
      companionId: undefined,
    });
  });

  it("sends once during pending preflight and preserves newer input", async () => {
    const id = "send-preflight";
    mocks.startSession.mockResolvedValueOnce(info(id));
    await useChat.getState().startNew({ cwd: "/work" });
    let accept!: () => void;
    mocks.prompt.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          accept = () => resolve({ disposition: "started" });
        }),
    );
    useChat.getState().setDraft(id, "first prompt");
    useChat.getState().addAttachment(id, {
      id: "first",
      name: "first.txt",
      kind: "text",
      mimeType: "text/plain",
      size: 10,
      text: "first file",
    });
    const first = useChat.getState().send(id, "first prompt");
    await useChat.getState().send(id, "first prompt");
    expect(mocks.prompt).toHaveBeenCalledExactlyOnceWith({
      sessionId: id,
      message: 'first prompt\n\n<file name="first.txt">\nfirst file\n</file>',
      images: undefined,
      behavior: "steer",
    });
    expect(useChat.getState().activeSession()?.draft).toBe("first prompt");
    useChat.getState().setDraft(id, "next prompt");
    useChat.getState().addAttachment(id, {
      id: "next",
      name: "next.txt",
      kind: "text",
      mimeType: "text/plain",
      size: 9,
      text: "next file",
    });
    accept();
    await first;
    expect(useChat.getState().activeSession()?.draft).toBe("next prompt");
    expect(
      useChat
        .getState()
        .activeSession()
        ?.attachments.map((a) => a.id),
    ).toEqual(["next"]);
  });

  it("sends a message once a compaction that pi refuses prompts during ends", async () => {
    const id = "send-after-compaction";
    mocks.startSession.mockResolvedValueOnce(info(id));
    await useChat.getState().startNew({ cwd: "/work" });
    const chat = useChat.getState();
    chat.applyEvent({
      sessionId: id,
      kind: "extension-ui",
      raw: {
        id: "s1",
        method: "setStatus",
        statusKey: "brandy-agent:compaction",
        statusText: "80",
      },
    });
    chat.applyEvent({
      sessionId: id,
      kind: "event",
      raw: { type: "compaction_start", reason: "manual" },
    });
    expect(useChat.getState().activeSession()).toMatchObject({
      compacting: true,
      compactionReason: "threshold",
    });
    chat.setDraft(id, "next question");
    const sending = chat.send(id, "next question");
    await Promise.resolve();
    expect(mocks.prompt).not.toHaveBeenCalled();
    expect(useChat.getState().activeSession()).toMatchObject({ submitting: true, held: true });
    chat.applyEvent({
      sessionId: id,
      kind: "event",
      raw: { type: "compaction_end", reason: "manual", aborted: true },
    });
    await sending;
    expect(mocks.prompt).toHaveBeenCalledExactlyOnceWith({
      sessionId: id,
      message: "next question",
      images: undefined,
      behavior: "steer",
    });
    expect(useChat.getState().activeSession()).toMatchObject({ submitting: false, draft: "" });
    expect(useChat.getState().activeSession()?.held).toBeUndefined();
  });

  it("refuses a file whose read ends while the message is held", async () => {
    const id = "attach-while-held";
    mocks.startSession.mockResolvedValueOnce(info(id));
    await useChat.getState().startNew({ cwd: "/work" });
    const chat = useChat.getState();
    chat.applyEvent({
      sessionId: id,
      kind: "event",
      raw: { type: "compaction_start", reason: "manual" },
    });
    const sending = chat.send(id, "with a picture");
    await Promise.resolve();
    expect(useChat.getState().activeSession()?.held).toBe(true);
    vi.mocked(toast).mockClear();
    // The Composer read the image before Send and hands it over now.
    chat.addAttachment(id, {
      id: "late",
      name: "late.png",
      kind: "image",
      mimeType: "image/png",
      size: 3,
      data: "cG5n",
    });
    expect(useChat.getState().activeSession()?.attachments).toEqual([]);
    expect(toast).toHaveBeenCalledWith(
      "The message is waiting to send. Press Esc to change it, then attach.",
    );
    chat.applyEvent({
      sessionId: id,
      kind: "event",
      raw: { type: "compaction_end", reason: "manual", aborted: true },
    });
    await sending;
    expect(mocks.prompt).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: "with a picture", images: undefined }),
    );
    expect(useChat.getState().activeSession()?.attachments).toEqual([]);
  });

  it("keeps a held message in the composer when the hold is cancelled", async () => {
    const id = "cancel-held-send";
    mocks.startSession.mockResolvedValueOnce(info(id));
    await useChat.getState().startNew({ cwd: "/work" });
    const chat = useChat.getState();
    chat.applyEvent({
      sessionId: id,
      kind: "event",
      raw: { type: "compaction_start", reason: "manual" },
    });
    chat.setDraft(id, "not yet");
    const sending = chat.send(id, "not yet");
    await Promise.resolve();
    expect(useChat.getState().activeSession()?.held).toBe(true);
    chat.cancelHeld(id);
    await sending;
    chat.applyEvent({
      sessionId: id,
      kind: "event",
      raw: { type: "compaction_end", reason: "manual", aborted: true },
    });
    expect(mocks.prompt).not.toHaveBeenCalled();
    expect(useChat.getState().activeSession()).toMatchObject({
      submitting: false,
      draft: "not yet",
    });
    expect(useChat.getState().activeSession()?.held).toBeUndefined();
  });

  it("holds a prompt pi refused because a compaction started meanwhile", async () => {
    const id = "refused-during-compaction";
    mocks.startSession.mockResolvedValueOnce(info(id));
    await useChat.getState().startNew({ cwd: "/work" });
    const chat = useChat.getState();
    mocks.prompt.mockRejectedValueOnce(
      new Error(
        "pi prompt: Cannot submit a prompt while compaction is in progress. Wait for compaction to finish and retry.",
      ),
    );
    const sending = chat.send(id, "raced");
    await vi.waitFor(() => expect(useChat.getState().activeSession()?.held).toBe(true));
    // The compaction_start event reaches the page after pi's answer.
    chat.applyEvent({
      sessionId: id,
      kind: "event",
      raw: { type: "compaction_start", reason: "manual" },
    });
    await Promise.resolve();
    expect(mocks.prompt).toHaveBeenCalledOnce();
    chat.applyEvent({
      sessionId: id,
      kind: "event",
      raw: {
        type: "compaction_end",
        reason: "manual",
        result: { summary: "Summary", tokensBefore: 100, firstKeptEntryId: "e1" },
      },
    });
    await sending;
    expect(mocks.prompt).toHaveBeenCalledTimes(2);
    expect(useChat.getState().activeSession()).toMatchObject({ submitting: false });
    expect(useChat.getState().activeSession()?.error).toBeUndefined();
  });

  const REFUSAL =
    "pi prompt: Cannot submit a prompt while compaction is in progress. Wait for compaction to finish and retry.";
  const compactionEvent = (id: string, type: "compaction_start" | "compaction_end") =>
    useChat.getState().applyEvent({
      sessionId: id,
      kind: "event",
      raw:
        type === "compaction_start"
          ? { type, reason: "manual" }
          : { type, reason: "manual", errorMessage: "Compaction failed" },
    });

  it("sends a refused prompt again at once when the compaction already ended", async () => {
    const id = "refused-after-compaction-ended";
    mocks.startSession.mockResolvedValueOnce(info(id));
    await useChat.getState().startNew({ cwd: "/work" });
    // The compaction fails at once; both events reach the page before pi's answer.
    mocks.prompt.mockImplementationOnce(async () => {
      compactionEvent(id, "compaction_start");
      compactionEvent(id, "compaction_end");
      throw new Error(REFUSAL);
    });
    mocks.prompt.mockResolvedValueOnce(undefined);
    const seen: (boolean | undefined)[] = [];
    const unsubscribe = useChat.subscribe((state) => seen.push(state.sessions[id]?.held));
    try {
      await useChat.getState().send(id, "raced");
    } finally {
      unsubscribe();
    }
    expect(mocks.prompt).toHaveBeenCalledTimes(2);
    expect(seen).not.toContain(true);
    expect(useChat.getState().activeSession()).toMatchObject({ submitting: false });
  });

  it("holds a refused prompt again when it is refused after a resend", async () => {
    const id = "refused-twice";
    mocks.startSession.mockResolvedValueOnce(info(id));
    await useChat.getState().startNew({ cwd: "/work" });
    mocks.prompt.mockImplementationOnce(async () => {
      compactionEvent(id, "compaction_start");
      compactionEvent(id, "compaction_end");
      throw new Error(REFUSAL);
    });
    // A second compaction began before the resend; its start has not reached the page.
    mocks.prompt.mockRejectedValueOnce(new Error(REFUSAL));
    mocks.prompt.mockResolvedValueOnce(undefined);
    const sending = useChat.getState().send(id, "raced");
    await vi.waitFor(() => expect(useChat.getState().activeSession()?.held).toBe(true));
    await Promise.resolve();
    expect(mocks.prompt).toHaveBeenCalledTimes(2);
    compactionEvent(id, "compaction_start");
    compactionEvent(id, "compaction_end");
    await sending;
    expect(mocks.prompt).toHaveBeenCalledTimes(3);
    expect(useChat.getState().activeSession()?.held).toBeUndefined();
  });

  it("holds a message during a tree navigation and sends it once the branch is shown", async () => {
    const id = "send-during-navigation";
    mocks.startSession.mockResolvedValueOnce(info(id));
    await useChat.getState().startNew({ cwd: "/work" });
    const moved = deferred<undefined>();
    mocks.navigateTree.mockReturnValueOnce(moved.promise);
    mocks.getEntries.mockResolvedValue({ leafId: "c" });
    mocks.readSessionAt.mockResolvedValue({ entries: [], name: "" });
    const navigation = useChat.getState().navigateTree(id, "c", true);
    expect(useChat.getState().activeSession()?.navigating).toBe(true);
    const sending = useChat.getState().send(id, "after the move");
    await Promise.resolve();
    expect(mocks.prompt).not.toHaveBeenCalled();
    expect(useChat.getState().activeSession()?.held).toBe(true);
    moved.resolve(undefined);
    await navigation;
    await sending;
    expect(mocks.readSessionAt).toHaveBeenCalled();
    expect(mocks.prompt).toHaveBeenCalledOnce();
    expect(useChat.getState().activeSession()).toMatchObject({ submitting: false, draft: "" });
    expect(useChat.getState().activeSession()?.navigating).toBeUndefined();
  });

  it("holds a prompt pi refused during a tree navigation until it ends", async () => {
    const id = "refused-during-navigation";
    mocks.startSession.mockResolvedValueOnce(info(id));
    await useChat.getState().startNew({ cwd: "/work" });
    const moved = deferred<undefined>();
    mocks.navigateTree.mockReturnValueOnce(moved.promise);
    mocks.getEntries.mockResolvedValue({ leafId: "c" });
    mocks.readSessionAt.mockResolvedValue({ entries: [], name: "" });
    // The prompt reached pi before the page marked the navigation.
    const asked = deferred<undefined>();
    mocks.prompt.mockReturnValueOnce(asked.promise.then(() => Promise.reject(new Error(REFUSAL))));
    const sending = useChat.getState().send(id, "raced");
    await Promise.resolve();
    const navigation = useChat.getState().navigateTree(id, "c", true);
    asked.resolve(undefined);
    await vi.waitFor(() => expect(useChat.getState().activeSession()?.held).toBe(true));
    expect(mocks.prompt).toHaveBeenCalledOnce();
    moved.resolve(undefined);
    await navigation;
    await sending;
    expect(mocks.prompt).toHaveBeenCalledTimes(2);
    expect(useChat.getState().activeSession()?.held).toBeUndefined();
  });

  it("knows a compaction outside a run blocks prompts after reattaching", async () => {
    const id = "reattach-during-compaction";
    mocks.startSession.mockResolvedValueOnce({ ...info(id), compacting: true });
    await useChat.getState().startNew({ cwd: "/work" });
    expect(useChat.getState().activeSession()).toMatchObject({
      compacting: true,
      compactionBlocksPrompt: true,
    });
  });

  it("sends at once during a compaction pi runs inside a run", async () => {
    const id = "send-during-auto-compaction";
    mocks.startSession.mockResolvedValueOnce(info(id));
    await useChat.getState().startNew({ cwd: "/work" });
    const chat = useChat.getState();
    chat.applyEvent({
      sessionId: id,
      kind: "event",
      raw: { type: "compaction_start", reason: "threshold" },
    });
    await chat.send(id, "queued by pi");
    expect(mocks.prompt).toHaveBeenCalledOnce();
  });

  it.each(["composer", "extension"])(
    "does not consume a later %s draft with the same text",
    async (source) => {
      const id = `same-draft-text-${source}`;
      mocks.startSession.mockResolvedValueOnce(info(id));
      await useChat.getState().startNew({ cwd: "/work", draft: "same text" });
      let accept!: () => void;
      mocks.prompt.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            accept = () => resolve({ disposition: "started" });
          }),
      );
      const pending = useChat.getState().send(id, "same text");
      for (const text of ["different text", "same text"]) {
        if (source === "composer") useChat.getState().setDraft(id, text);
        else
          useChat.getState().applyEvent({
            sessionId: id,
            kind: "extension-ui",
            raw: { type: "extension_ui_request", id: text, method: "set_editor_text", text },
          });
      }
      accept();
      await pending;
      expect(useChat.getState().activeSession()?.draft).toBe("same text");
      expect(localStorage.getItem(`brandy-agent:draft:${info(id).file}`)).toBe("same text");
    },
  );

  it("serializes and consumes an empty text attachment sent alone", async () => {
    const id = "empty-text-attachment";
    mocks.startSession.mockResolvedValueOnce(info(id));
    await useChat.getState().startNew({ cwd: "/work" });
    useChat.getState().addAttachment(id, {
      id: "file",
      name: "empty.txt",
      kind: "text",
      mimeType: "text/plain",
      size: 0,
      text: "",
    });
    mocks.prompt.mockResolvedValueOnce({ disposition: "started" });
    await useChat.getState().send(id, "");
    expect(mocks.prompt).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: '\n\n<file name="empty.txt">\n\n</file>',
      }),
    );
    expect(useChat.getState().activeSession()?.attachments).toEqual([]);
  });

  describe("first send with attachments", () => {
    const image = {
      id: "img",
      kind: "image" as const,
      name: "shot.png",
      mimeType: "image/png",
      data: "aGVsbG8=",
      size: 5,
    };
    const notes = {
      id: "notes",
      kind: "text" as const,
      name: "notes.md",
      mimeType: "text/markdown",
      text: "# Notes",
      size: 7,
    };

    it("carries blank-chat attachments into the new session and the prompt", async () => {
      const id = "first-attach";
      mocks.startSession.mockResolvedValueOnce(info(id));
      mocks.prompt.mockResolvedValueOnce({ disposition: "started" });
      const key = await useChat.getState().startNew({
        cwd: "/work",
        draft: "review these",
        attachments: [image, notes],
      });
      expect(key).toBe(id);
      expect(useChat.getState().sessions[id]?.attachments).toEqual([image, notes]);
      await useChat.getState().send(id, "review these");
      expect(mocks.prompt).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          sessionId: id,
          message: 'review these\n\n<file name="notes.md">\n# Notes\n</file>',
          images: [{ type: "image", data: image.data, mimeType: "image/png" }],
        }),
      );
      expect(useChat.getState().sessions[id]?.attachments).toEqual([]);
    });

    it("sends attachments without text", async () => {
      const id = "first-attach-only";
      mocks.startSession.mockResolvedValueOnce(info(id));
      mocks.prompt.mockResolvedValueOnce({ disposition: "started" });
      const key = await useChat
        .getState()
        .startNew({ cwd: "/work", draft: "", attachments: [image] });
      await useChat.getState().send(key!, "");
      expect(mocks.prompt).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          message: "",
          images: [expect.objectContaining({ data: image.data })],
        }),
      );
    });

    it("leaves no placeholder when the session does not start", async () => {
      mocks.startSession.mockRejectedValueOnce(new Error("pi unavailable"));
      const key = await useChat
        .getState()
        .startNew({ cwd: "/work", draft: "", attachments: [image] });
      expect(key).toBeUndefined();
      expect(useChat.getState().sessions).toEqual({});
      expect(useChat.getState().activeKey).toBeNull();
      expect(mocks.prompt).not.toHaveBeenCalled();
    });

    it("keeps the attachments on the session when the prompt fails", async () => {
      const id = "first-attach-fail";
      mocks.startSession.mockResolvedValueOnce(info(id));
      mocks.prompt.mockRejectedValueOnce(new Error("pi exited"));
      const key = await useChat
        .getState()
        .startNew({ cwd: "/work", draft: "look", attachments: [notes] });
      await useChat.getState().send(key!, "look");
      expect(useChat.getState().sessions[id]).toMatchObject({
        attachments: [notes],
        draft: "look",
        error: "pi exited",
      });
    });
  });

  it("keeps another chat untouched when a send completes after switching", async () => {
    const first = "send-background";
    const other = "send-foreground";
    mocks.startSession.mockResolvedValueOnce(info(first)).mockResolvedValueOnce(info(other));
    await useChat.getState().startNew({ cwd: "/work", draft: "initial draft" });
    let accept!: () => void;
    mocks.prompt.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          accept = () => resolve({ disposition: "started" });
        }),
    );
    const pending = useChat.getState().send(first, "initial draft");
    await useChat.getState().startNew({ cwd: "/work", draft: "other draft" });
    useChat
      .getState()
      .applyEvent({ sessionId: first, kind: "event", raw: { type: "agent_start" } });
    useChat
      .getState()
      .applyEvent({ sessionId: first, kind: "event", raw: { type: "agent_settled" } });
    accept();
    await pending;
    expect(useChat.getState().sessions[first]).toMatchObject({
      draft: "",
      submitting: false,
      streaming: false,
    });
    expect(useChat.getState().activeSession()).toMatchObject({
      key: other,
      draft: "other draft",
      streaming: false,
    });
  });

  it("returns to the empty composer when initial session creation fails", async () => {
    mocks.startSession.mockRejectedValueOnce(new Error("pi unavailable"));
    const key = await useChat.getState().startNew({ cwd: "/work", draft: "first draft" });
    expect(key).toBeUndefined();
    expect(useChat.getState().sessions).toEqual({});
    expect(useChat.getState().activeKey).toBeNull();
    expect(mocks.prompt).not.toHaveBeenCalled();
  });

  it("passes explicit followUp before events and clears only accepted draft", async () => {
    const id = "send-follow-up";
    mocks.startSession.mockResolvedValueOnce(info(id));
    await useChat.getState().startNew({ cwd: "/work" });
    useChat.getState().setDraft(id, "follow up");
    mocks.prompt.mockResolvedValueOnce({ disposition: "queued" });
    await useChat.getState().send(id, "follow up", "followUp");
    expect(mocks.prompt).toHaveBeenCalledWith(expect.objectContaining({ behavior: "followUp" }));
    expect(useChat.getState().activeSession()?.draft).toBe("");
  });

  it("stays running after an assistant error until pi settles", async () => {
    const id = "send-settled";
    mocks.startSession.mockResolvedValueOnce(info(id));
    await useChat.getState().startNew({ cwd: "/work" });
    useChat.getState().applyEvent({ sessionId: id, kind: "event", raw: { type: "agent_start" } });
    useChat.getState().applyEvent({
      sessionId: id,
      kind: "event",
      raw: {
        type: "message_end",
        message: { role: "assistant", stopReason: "error", content: [] },
      },
    });
    expect(useChat.getState().activeSession()?.streaming).toBe(true);
    useChat.getState().applyEvent({ sessionId: id, kind: "event", raw: { type: "agent_settled" } });
    expect(useChat.getState().activeSession()?.streaming).toBe(false);
  });

  it("restores the draft and attachments when a prompt fails", async () => {
    mocks.startSession.mockResolvedValue(info("send-1"));
    await useChat.getState().startNew({ cwd: "/work" });
    const key = "send-1";
    useChat.getState().setDraft(key, "explain the cache");
    useChat.getState().addAttachment(key, {
      id: "a1",
      kind: "text",
      name: "notes.txt",
      mimeType: "text/plain",
      text: "notes",
      size: 5,
    });
    mocks.prompt.mockRejectedValueOnce(new Error("pi exited"));

    await useChat.getState().send(key, "explain the cache");

    const session = useChat.getState().sessions[key];
    expect(session?.draft).toBe("explain the cache");
    expect(session?.attachments).toHaveLength(1);
    expect(session?.error).toBe("pi exited");
  });

  it("keeps a timestamp on completed messages", async () => {
    mocks.startSession.mockResolvedValue(info("time-1"));
    await useChat.getState().startNew({ cwd: "/work" });

    useChat.getState().applyEvent({
      sessionId: "time-1",
      kind: "event",
      raw: {
        type: "message_end",
        message: { role: "user", content: "hello", timestamp: 1730000000000 },
      },
    });

    const item = useChat.getState().items("time-1")[0];
    expect(item?.kind).toBe("user");
    if (item?.kind === "user") {
      expect(item.timestamp).toBe(new Date(1730000000000).toISOString());
    }
  });

  it("keeps the context breakdown from the session transcript", async () => {
    mocks.startSession.mockResolvedValue(info("ctx-1"));
    mocks.readSession.mockResolvedValue({
      entries: [],
      name: "Session",
      context: { system: 100, tools: 200, skills: 50, project: 25 },
    });

    await useChat.getState().openSummary({
      path: "/sessions/ctx-1.jsonl",
      title: "Session",
      cwd: "/work",
    });

    expect(useChat.getState().sessions["ctx-1"]?.context).toEqual({
      system: 100,
      tools: 200,
      skills: 50,
      project: 25,
    });
  });

  it("keeps the earlier cursor and the todo snapshot of an opened session", async () => {
    mocks.startSession.mockResolvedValue(info("page-1"));
    mocks.readSession.mockResolvedValue({
      entries: [entry("a")],
      name: "Session",
      earlier: cursor("a"),
      todoSnapshot: entry("todo"),
    });

    await useChat.getState().openSummary({
      path: "/sessions/page-1.jsonl",
      title: "Session",
      cwd: "/work",
    });

    expect(mocks.readSession).toHaveBeenCalledWith(
      "/sessions/page-1.jsonl",
      expect.any(AbortSignal),
    );
    expect(useChat.getState().sessions["page-1"]).toMatchObject({
      earlier: cursor("a"),
      todoSnapshot: { id: "todo" },
    });
  });

  it("keeps the shown history when the navigated leaf is not in the file", async () => {
    await pagedSession("leaf-1", ["a"]);
    const entries = useChat.getState().sessions["leaf-1"]!.entries;
    mocks.navigateTree.mockResolvedValue(undefined);
    mocks.getEntries.mockResolvedValue({ leafId: "far" });
    mocks.readSessionAt.mockRejectedValue(new Error("session leaf is not in the session file"));

    await expect(useChat.getState().navigateTree("leaf-1", "far", false)).rejects.toThrow(
      "Moved in pi, but that point is not in the session file yet. The shown history is unchanged.",
    );

    expect(mocks.readSessionAt).toHaveBeenCalledWith(
      "/sessions/leaf-1.jsonl",
      "far",
      expect.any(AbortSignal),
    );
    expect(useChat.getState().sessions["leaf-1"]?.entries).toBe(entries);
  });

  it("passes other transcript read errors through unchanged", async () => {
    mocks.startSession.mockResolvedValue(info("read-4"));
    await useChat.getState().startNew({ cwd: "/work" });
    mocks.readSessionAt.mockRejectedValue(new Error("open failed"));

    await expect(useChat.getState().refreshTranscript("read-4", "x")).rejects.toThrow(
      "open failed",
    );
  });

  describe("earlier pages", () => {
    it("prepends a page once even when asked twice", async () => {
      await pagedSession("pg-1", ["c", "d"], cursor("c"));
      const read = deferred<unknown>();
      mocks.readSessionEarlier.mockReturnValue(read.promise);

      const first = useChat.getState().loadEarlier("pg-1");
      const second = useChat.getState().loadEarlier("pg-1");
      expect(useChat.getState().sessions["pg-1"]?.loadingEarlier).toBe(true);
      read.resolve({ entries: [entry("a"), entry("b")], earlier: cursor("a") });
      await Promise.all([first, second]);

      expect(mocks.readSessionEarlier).toHaveBeenCalledExactlyOnceWith(
        "/sessions/pg-1.jsonl",
        cursor("c"),
        expect.any(AbortSignal),
      );
      const session = useChat.getState().sessions["pg-1"]!;
      expect(ids(session.entries)).toEqual(["a", "b", "c", "d"]);
      expect(session.earlier).toEqual(cursor("a"));
      expect(session.loadingEarlier).toBe(false);
    });

    it("aborts the read when the session closes", async () => {
      await pagedSession("pg-2", ["c"], cursor("c"));
      let signal: AbortSignal | undefined;
      mocks.readSessionEarlier.mockImplementation(
        (_path: string, _cursor: unknown, s: AbortSignal) => {
          signal = s;
          return new Promise((_, reject) => s.addEventListener("abort", () => reject(s.reason)));
        },
      );

      const load = useChat.getState().loadEarlier("pg-2");
      await useChat.getState().close("pg-2");
      await load;

      expect(signal?.aborted).toBe(true);
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("aborts a tree move's read when the session closes", async () => {
      await pagedSession("pg-9", ["c"]);
      mocks.navigateTree.mockResolvedValue(undefined);
      mocks.getEntries.mockResolvedValue({ leafId: "c" });
      let signal: AbortSignal | undefined;
      let started!: () => void;
      const reading = new Promise<void>((resolve) => (started = resolve));
      mocks.readSessionAt.mockImplementation((_path: string, _leaf: string, s: AbortSignal) => {
        signal = s;
        started();
        return new Promise((_, reject) => s.addEventListener("abort", () => reject(s.reason)));
      });

      const move = useChat.getState().navigateTree("pg-9", "c", false);
      await reading;
      await useChat.getState().close("pg-9");

      // Without the abort the read never settles; the guard bounds the wait.
      const outcome = await Promise.race([
        move.then(() => "settled"),
        new Promise((resolve) => setTimeout(() => resolve("still reading"), 500)),
      ]);
      expect(outcome).toBe("settled");
      expect(signal?.aborted).toBe(true);
    });

    it("close during a fork read resolves false and shows no toast", async () => {
      await pagedSession("pg-10", ["c"]);
      mocks.forkSession.mockResolvedValueOnce({ ...info("pg-10"), file: "/sessions/fork.jsonl" });
      let started!: () => void;
      const reading = new Promise<void>((resolve) => (started = resolve));
      mocks.readSession.mockImplementationOnce((_path: string, s: AbortSignal) => {
        started();
        return new Promise((_, reject) => s.addEventListener("abort", () => reject(s.reason)));
      });

      const fork = useChat.getState().fork("pg-10", "c");
      await reading;
      await useChat.getState().close("pg-10");

      await expect(fork).resolves.toBe(false);
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("reads the newest page again when the file was rewritten", async () => {
      await pagedSession("pg-3", ["c", "d"], cursor("c"));
      mocks.readSessionEarlier.mockRejectedValue(new Error("session history changed"));
      mocks.getEntries.mockResolvedValue({ leafId: "d2" });
      mocks.readSessionAt.mockResolvedValue({
        entries: [entry("c2"), entry("d2")],
        name: "",
        earlier: cursor("c2"),
      });

      await useChat.getState().loadEarlier("pg-3");

      expect(mocks.readSessionAt).toHaveBeenCalledWith(
        "/sessions/pg-3.jsonl",
        "d2",
        expect.any(AbortSignal),
      );
      const session = useChat.getState().sessions["pg-3"]!;
      expect(ids(session.entries)).toEqual(["c2", "d2"]);
      expect(session.earlier).toEqual(cursor("c2"));
      expect(toast.info).toHaveBeenCalledWith(
        "The session file changed. Showing its latest messages.",
      );
    });

    it("puts live entries that arrive during a load after the page", async () => {
      await pagedSession("pg-4", ["c"], cursor("c"));
      const read = deferred<unknown>();
      mocks.readSessionEarlier.mockReturnValue(read.promise);

      const load = useChat.getState().loadEarlier("pg-4");
      useChat.getState().applyEvent({
        sessionId: "pg-4",
        kind: "event",
        raw: { type: "message_end", message: { role: "user", content: "live", timestamp: 7 } },
      });
      read.resolve({ entries: [entry("a"), entry("b")] });
      await load;

      const session = useChat.getState().sessions["pg-4"]!;
      expect(ids(session.entries).slice(0, 3)).toEqual(["a", "b", "c"]);
      expect(session.entries).toHaveLength(4);
      expect(session.entries[3]?.id).toMatch(/^live-7-/);
      expect(session.earlier).toBeUndefined();
    });

    it("forks from an entry of an earlier page with its persisted id", async () => {
      await pagedSession("pg-5", ["c"], cursor("c"));
      mocks.readSessionEarlier.mockResolvedValue({ entries: [entry("a")] });
      await useChat.getState().loadEarlier("pg-5");
      mocks.forkSession.mockResolvedValueOnce({ ...info("pg-5"), file: "/sessions/fork.jsonl" });

      await expect(useChat.getState().fork("pg-5", "a")).resolves.toBe(true);

      expect(mocks.forkSession).toHaveBeenCalledExactlyOnceWith("pg-5", "a");
      expect(mocks.getEntries).not.toHaveBeenCalled();
    });

    it("keeps the loaded pages when a re-read starts inside them", async () => {
      await pagedSession("pg-6", ["a", "b", "c", "d"], cursor("a"));
      mocks.readSessionAt.mockResolvedValue({
        entries: [entry("c"), entry("d2")],
        name: "",
        earlier: cursor("c"),
        todoSnapshot: entry("todo"),
      });

      await useChat.getState().refreshTranscript("pg-6", "d2");

      const session = useChat.getState().sessions["pg-6"]!;
      expect(ids(session.entries)).toEqual(["a", "b", "c", "d2"]);
      // The oldest loaded page's cursor, not the new page's.
      expect(session.earlier).toEqual(cursor("a"));
      expect(session.todoSnapshot?.id).toBe("todo");
    });

    it("replaces the history when a re-read starts outside it", async () => {
      await pagedSession("pg-7", ["a", "b"], cursor("a"));
      mocks.readSessionAt.mockResolvedValue({
        entries: [entry("x"), entry("y")],
        name: "",
        earlier: cursor("x"),
      });

      await useChat.getState().refreshTranscript("pg-7", "y");

      const session = useChat.getState().sessions["pg-7"]!;
      expect(ids(session.entries)).toEqual(["x", "y"]);
      expect(session.earlier).toEqual(cursor("x"));
    });

    it("drops a page read before a re-read replaced the history", async () => {
      await pagedSession("pg-8", ["c"], cursor("c"));
      const read = deferred<unknown>();
      mocks.readSessionEarlier.mockReturnValue(read.promise);
      mocks.readSessionAt.mockResolvedValue({
        entries: [entry("x")],
        name: "",
        earlier: cursor("x"),
      });

      const load = useChat.getState().loadEarlier("pg-8");
      await useChat.getState().refreshTranscript("pg-8", "x");
      read.resolve({ entries: [entry("a"), entry("b")] });
      await load;

      const session = useChat.getState().sessions["pg-8"]!;
      expect(ids(session.entries)).toEqual(["x"]);
      expect(session.earlier).toEqual(cursor("x"));
      expect(session.loadingEarlier).toBe(false);
    });

    it("loads the page before a splice without repeating an entry", async () => {
      await pagedSession("pg-9", ["c", "d"], cursor("c"));
      mocks.readSessionAt.mockResolvedValue({
        entries: [entry("d"), entry("e")],
        name: "",
        earlier: cursor("d"),
      });
      await useChat.getState().refreshTranscript("pg-9", "e");
      mocks.readSessionEarlier.mockResolvedValue({ entries: [entry("a"), entry("b")] });

      await useChat.getState().loadEarlier("pg-9");

      expect(mocks.readSessionEarlier).toHaveBeenCalledWith(
        "/sessions/pg-9.jsonl",
        cursor("c"),
        expect.any(AbortSignal),
      );
      expect(ids(useChat.getState().sessions["pg-9"]!.entries)).toEqual(["a", "b", "c", "d", "e"]);
    });
  });

  it("updates displayed context usage to the selected branch after navigation", async () => {
    const previous = { tokens: 12000, contextWindow: 200000, percent: 6 };
    const selected = { tokens: 4000, contextWindow: 200000, percent: 2 };
    mocks.getStats.mockResolvedValue({ contextUsage: previous });
    await pagedSession("ctx-branch", ["a", "b"]);
    expect(useChat.getState().sessions["ctx-branch"]?.stats?.contextUsage).toEqual(previous);
    mocks.navigateTree.mockResolvedValue(undefined);
    mocks.getEntries.mockResolvedValue({ leafId: "c" });
    mocks.readSessionAt.mockResolvedValue({ entries: [entry("a"), entry("c")], name: "" });
    mocks.getStats.mockResolvedValue({ contextUsage: selected });

    await useChat.getState().navigateTree("ctx-branch", "c", false);

    const current = useChat.getState().sessions["ctx-branch"]!;
    expect(ids(current.entries)).toEqual(["a", "c"]);
    expect(current.stats?.contextUsage).toEqual(selected);
  });

  it("retains a pending usage response when navigation fails", async () => {
    const usage = { tokens: 12000, contextWindow: 200000, percent: 6 };
    const pending = deferred<{ contextUsage: typeof usage }>();
    mocks.getStats.mockReturnValueOnce(pending.promise);
    await pagedSession("ctx-failed", ["a", "b"]);
    mocks.navigateTree.mockRejectedValueOnce(new Error("Navigation failed"));

    try {
      await expect(useChat.getState().navigateTree("ctx-failed", "c", false)).rejects.toThrow(
        "Navigation failed",
      );
    } finally {
      pending.resolve({ contextUsage: usage });
      await pending.promise;
    }

    const current = useChat.getState().sessions["ctx-failed"]!;
    expect(ids(current.entries)).toEqual(["a", "b"]);
    expect(current.stats?.contextUsage).toEqual(usage);
    expect(mocks.getStats).toHaveBeenCalledTimes(1);
  });

  it("completes navigation while the selected branch usage refresh is pending", async () => {
    const previous = { tokens: 12000, contextWindow: 200000, percent: 6 };
    const selected = { tokens: 4000, contextWindow: 200000, percent: 2 };
    mocks.getStats.mockResolvedValueOnce({ contextUsage: previous });
    await pagedSession("ctx-deferred", ["a", "b"]);
    mocks.navigateTree.mockResolvedValue(undefined);
    mocks.getEntries.mockResolvedValue({ leafId: "c" });
    mocks.readSessionAt.mockResolvedValue({ entries: [entry("a"), entry("c")], name: "" });
    const pending = deferred<{ contextUsage: typeof selected }>();
    const refreshStarted = deferred<void>();
    mocks.getStats.mockImplementationOnce(() => {
      refreshStarted.resolve();
      return pending.promise;
    });
    const navigation = useChat.getState().navigateTree("ctx-deferred", "c", false);
    try {
      await refreshStarted.promise;
      // The transcript and navigation must settle independently of the usage RPC.
      const completed = await Promise.race([
        navigation.then(() => true),
        new Promise<boolean>((resolve) => setImmediate(() => resolve(false))),
      ]);
      expect(completed).toBe(true);
      expect(ids(useChat.getState().sessions["ctx-deferred"]!.entries)).toEqual(["a", "c"]);
      expect(useChat.getState().sessions["ctx-deferred"]?.stats?.contextUsage).toEqual(previous);
    } finally {
      pending.resolve({ contextUsage: selected });
      await navigation;
    }
    expect(useChat.getState().sessions["ctx-deferred"]?.stats?.contextUsage).toEqual(selected);
  });

  it("keeps the selected branch context breakdown when opening context details", async () => {
    const selected = { system: 1, tools: 2, skills: 3, project: 4 };
    const latest = { system: 5, tools: 6, skills: 7, project: 8 };
    await pagedSession("ctx-leaf", ["a", "b"]);
    mocks.navigateTree.mockResolvedValue(undefined);
    mocks.getEntries.mockResolvedValue({ leafId: "c" });
    mocks.readSessionAt.mockImplementation(async (_path: string, leaf: string) => ({
      entries: [entry("a"), entry(leaf || "b")],
      name: "",
      context: leaf === "c" ? selected : latest,
    }));

    await useChat.getState().navigateTree("ctx-leaf", "c", false);
    expect(useChat.getState().sessions["ctx-leaf"]?.context).toEqual(selected);
    await useChat.getState().refreshContext("ctx-leaf");
    expect(ids(useChat.getState().sessions["ctx-leaf"]!.entries)).toEqual(["a", "c"]);
    expect(useChat.getState().sessions["ctx-leaf"]?.context).toEqual(selected);
  });

  it("ignores context and usage responses from before branch navigation", async () => {
    const previous = { system: 1, tools: 2, skills: 3, project: 4 };
    const selected = { system: 5, tools: 6, skills: 7, project: 8 };
    const previousUsage = { tokens: 12000, contextWindow: 200000, percent: 6 };
    const selectedUsage = { tokens: 4000, contextWindow: 200000, percent: 2 };
    const oldStats = Promise.withResolvers<{ contextUsage: typeof previousUsage }>();
    mocks.getStats.mockReturnValueOnce(oldStats.promise);
    await pagedSession("ctx-stale", ["a", "b"]);

    const oldRead = Promise.withResolvers<{
      entries: [];
      name: string;
      context: typeof previous;
    }>();
    const readStarted = Promise.withResolvers<void>();
    mocks.getEntries.mockResolvedValueOnce({ leafId: "b" });
    mocks.readSessionAt.mockImplementationOnce(() => {
      readStarted.resolve();
      return oldRead.promise;
    });
    const opening = useChat.getState().refreshContext("ctx-stale");
    await readStarted.promise;

    mocks.navigateTree.mockResolvedValue(undefined);
    mocks.getEntries.mockResolvedValue({ leafId: "c" });
    mocks.readSessionAt.mockResolvedValue({
      entries: [entry("a"), entry("c")],
      name: "",
      context: selected,
    });
    mocks.getStats.mockResolvedValue({ contextUsage: selectedUsage });
    await useChat.getState().navigateTree("ctx-stale", "c", false);

    oldRead.resolve({ entries: [], name: "", context: previous });
    oldStats.resolve({ contextUsage: previousUsage });
    await opening;
    const current = useChat.getState().sessions["ctx-stale"]!;
    expect(current.context).toEqual(selected);
    expect(current.stats?.contextUsage).toEqual(selectedUsage);
  });

  it("refreshes the context breakdown on demand", async () => {
    mocks.startSession.mockResolvedValue(info("ctx-2"));
    await useChat.getState().startNew({ cwd: "/work" });
    mocks.readSessionAt.mockResolvedValue({
      entries: [],
      name: "",
      context: { system: 1, tools: 2, skills: 3, project: 4 },
    });

    await useChat.getState().refreshContext("ctx-2");

    expect(useChat.getState().sessions["ctx-2"]?.context).toEqual({
      system: 1,
      tools: 2,
      skills: 3,
      project: 4,
    });
  });

  it("loads context stats when a session starts", async () => {
    mocks.startSession.mockResolvedValue(info("stats-1"));
    mocks.getStats.mockResolvedValue({
      contextUsage: { tokens: 12000, contextWindow: 200000, percent: 6 },
    });

    await useChat.getState().startNew({ cwd: "/work" });

    await vi.waitFor(() => {
      expect(useChat.getState().sessions["stats-1"]?.stats?.contextUsage?.tokens).toBe(12000);
    });
    expect(mocks.getStats).toHaveBeenCalledWith("stats-1");
  });

  it("closes a process that finishes starting after its tab was closed", async () => {
    const start = Promise.withResolvers<SessionInfo>();
    mocks.startSession.mockReturnValue(start.promise);

    const opening = useChat.getState().startNew({ cwd: "/work" });
    const tempKey = Object.keys(useChat.getState().sessions)[0]!;
    await useChat.getState().close(tempKey);
    start.resolve(info("late-1"));
    await opening;

    expect(mocks.closeSession).toHaveBeenCalledWith("late-1");
    expect(useChat.getState().sessions["late-1"]).toBeUndefined();
  });

  it("drops late events from a closed session", async () => {
    mocks.startSession.mockResolvedValue(info("closed-1"));
    await useChat.getState().startNew({ cwd: "/work" });
    await useChat.getState().close("closed-1");
    useChat.getState().applyEvent({
      sessionId: "closed-1",
      kind: "status",
      status: "exited",
    });
    expect(useChat.getState().orphan["closed-1"]).toBeUndefined();
  });

  it("keeps a live Auto approval for the running tool card without adding a row", async () => {
    mocks.startSession.mockResolvedValue(info("auto-1"));
    await useChat.getState().startNew({ cwd: "/work" });
    useChat.setState((state) => ({
      sessions: {
        ...state.sessions,
        "auto-1": {
          ...state.sessions["auto-1"]!,
          live: {
            startedAt: 1,
            blocks: [{ kind: "tool", id: "c1", name: "bash", args: { command: "bun install" } }],
          },
        },
      },
    }));
    const before = useChat.getState().items("auto-1").length;
    const event = {
      sessionId: "auto-1",
      kind: "event",
      raw: {
        type: "entry_appended",
        entry: {
          id: "e1",
          type: "custom",
          customType: "brandy-agent-approval",
          data: {
            toolCallId: "c1",
            tool: "bash",
            risk: "low",
            reason: "Installs the declared dependencies.",
            model: "test/m",
            cached: false,
          },
        },
      },
    };
    useChat.getState().applyEvent(event);
    useChat.getState().applyEvent(event);
    const items = useChat.getState().items("auto-1");
    expect(items).toHaveLength(before);
    const live = items.at(-1);
    expect(live?.kind === "assistant" && live.blocks[0]).toMatchObject({
      kind: "tool",
      approval: { toolCallId: "c1", reason: "Installs the declared dependencies.", cached: false },
    });
    expect(
      useChat.getState().sessions["auto-1"]!.entries.filter((entry) => entry.type === "custom"),
    ).toHaveLength(1);
  });

  it("ignores other live custom entries", async () => {
    mocks.startSession.mockResolvedValue(info("custom-1"));
    await useChat.getState().startNew({ cwd: "/work" });
    useChat.getState().applyEvent({
      sessionId: "custom-1",
      kind: "event",
      raw: {
        type: "entry_appended",
        entry: { id: "p1", type: "custom", customType: "brandy-agent-plan", data: { plan: true } },
      },
    });
    expect(useChat.getState().sessions["custom-1"]!.entries).toEqual([]);
  });

  it("appends a background task notification from a live entry event", async () => {
    mocks.startSession.mockResolvedValue(info("notice-1"));
    await useChat.getState().startNew({ cwd: "/work" });

    useChat.getState().applyEvent({
      sessionId: "notice-1",
      kind: "event",
      raw: {
        type: "entry_appended",
        entry: {
          id: "n1",
          type: "custom_message",
          customType: "background-task-notification",
          display: true,
          content:
            "<background-task-notification><task-name>Build</task-name><status>failed</status></background-task-notification>",
          details: { name: "Build", status: "failed" },
        },
      },
    });

    expect(useChat.getState().items("notice-1")[0]).toMatchObject({
      kind: "notification",
      name: "Build",
      status: "failed",
    });
  });

  it("does not rename a session that has no pi process yet", async () => {
    const path = "/sessions/starting.jsonl";
    const start = Promise.withResolvers<SessionInfo>();
    mocks.startSession.mockReturnValueOnce(start.promise);
    const opening = useChat.getState().openSummary({ path, title: "Saved", cwd: "/work" });
    const key = `path:${path}`;
    expect(useChat.getState().sessions[key]?.appId).toBeFalsy();

    await expect(useChat.getState().rename(key, "New name")).resolves.toBe(false);
    expect(mocks.setName).not.toHaveBeenCalled();
    expect(useChat.getState().sessions[key]?.name).toBe("");

    start.reject(new Error("stopped"));
    await opening;
  });

  it("renames a live session and reports it", async () => {
    mocks.startSession.mockResolvedValue(info("rename-1"));
    mocks.setName.mockResolvedValue(undefined);
    await useChat.getState().startNew({ cwd: "/work" });

    await expect(useChat.getState().rename("rename-1", "  New name ")).resolves.toBe(true);
    expect(mocks.setName).toHaveBeenCalledExactlyOnceWith("rename-1", "New name");
    expect(useChat.getState().sessions["rename-1"]?.name).toBe("New name");
  });

  it("dismisses a dialog without answering it", async () => {
    mocks.startSession.mockResolvedValue(info("dialog-1"));
    await useChat.getState().startNew({ cwd: "/work" });
    useChat.getState().applyEvent({
      sessionId: "dialog-1",
      kind: "extension-ui",
      raw: {
        type: "extension_ui_request",
        id: "d1",
        method: "select",
        title: "Pick",
        options: ["A", "B"],
      },
    });
    expect(useChat.getState().sessions["dialog-1"]?.dialogs).toHaveLength(1);
    useChat.getState().dismissDialog("dialog-1", "d1");
    expect(useChat.getState().sessions["dialog-1"]?.dialogs).toHaveLength(0);
  });
  it("keeps a reopened history chat when the earlier start finishes later", async () => {
    const path = "/sessions/reopened.jsonl";
    const older = Promise.withResolvers<SessionInfo>();
    const newer = Promise.withResolvers<SessionInfo>();
    mocks.startSession.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const open = () => useChat.getState().openSummary({ path, title: "Saved", cwd: "/work" });

    const first = open();
    await useChat.getState().close(`path:${path}`);
    const second = open();
    newer.resolve({ ...info("newer"), file: path });
    await second;
    older.resolve({ ...info("older"), file: path });
    await first;

    expect(Object.keys(useChat.getState().sessions)).toEqual(["newer"]);
    expect(useChat.getState().activeKey).toBe("newer");
    expect(mocks.closeSession).toHaveBeenCalledExactlyOnceWith("older");
  });

  it("keeps a reopened history chat when the earlier start finishes first or fails", async () => {
    const path = "/sessions/reopened.jsonl";
    const older = Promise.withResolvers<SessionInfo>();
    const newer = Promise.withResolvers<SessionInfo>();
    const failed = Promise.withResolvers<SessionInfo>();
    mocks.startSession
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(failed.promise)
      .mockReturnValueOnce(newer.promise);
    const open = () => useChat.getState().openSummary({ path, title: "Saved", cwd: "/work" });

    const first = open();
    await useChat.getState().close(`path:${path}`);
    const second = open();
    await useChat.getState().close(`path:${path}`);
    const third = open();
    older.resolve({ ...info("older"), file: path });
    await first;
    failed.reject(new Error("pi exited"));
    await second;

    expect(useChat.getState().sessions[`path:${path}`]).toMatchObject({ status: "loading" });
    expect(mocks.closeSession).toHaveBeenCalledExactlyOnceWith("older");
    newer.resolve({ ...info("newer"), file: path });
    await third;
    expect(useChat.getState().sessions.newer).toMatchObject({ status: "ready", path });
  });

  it("forks a live user message from pi's persisted entry", async () => {
    mocks.startSession.mockResolvedValue(info("live-fork"));
    await useChat.getState().startNew({ cwd: "/work" });
    useChat.getState().applyEvent({
      sessionId: "live-fork",
      kind: "event",
      raw: {
        type: "message_end",
        message: { role: "user", content: "hello", timestamp: 1700000000123 },
      },
    });
    const liveId = useChat.getState().items("live-fork")[0]!.id;
    expect(liveId).toMatch(/^live-1700000000123-/);
    mocks.getEntries.mockResolvedValueOnce({
      entries: [
        { id: "earlier", type: "message", message: { role: "user", timestamp: 1 } },
        { id: "a1b2c3d4", type: "message", message: { role: "user", timestamp: 1700000000123 } },
      ],
    });
    mocks.forkSession.mockResolvedValueOnce({ ...info("live-fork"), file: "/sessions/fork.jsonl" });

    await expect(useChat.getState().fork("live-fork", liveId)).resolves.toBe(true);

    expect(mocks.getEntries).toHaveBeenCalledWith("live-fork");
    expect(mocks.forkSession).toHaveBeenCalledExactlyOnceWith("live-fork", "a1b2c3d4");
  });

  it("deletes a live reply by pi's persisted entry and reads the branch again", async () => {
    mocks.startSession.mockResolvedValue(info("live-delete"));
    await useChat.getState().startNew({ cwd: "/work" });
    const end = (message: Record<string, unknown>) =>
      useChat.getState().applyEvent({
        sessionId: "live-delete",
        kind: "event",
        raw: { type: "message_end", message },
      });
    end({ role: "user", content: "hello", timestamp: 7 });
    end({ role: "assistant", content: [{ type: "text", text: "hi" }], timestamp: 7 });
    useChat.getState().applyEvent({
      sessionId: "live-delete",
      kind: "event",
      raw: { type: "agent_settled" },
    });
    const reply = useChat.getState().items("live-delete")[1]!;
    expect(reply.kind).toBe("assistant");
    // The user message has the same time; the role picks the reply.
    mocks.getEntries
      .mockResolvedValueOnce({
        entries: [
          { id: "u1", type: "message", message: { role: "user", timestamp: 7 } },
          { id: "a1", type: "message", message: { role: "assistant", timestamp: 7 } },
        ],
      })
      .mockResolvedValueOnce({ leafId: "d1" });
    mocks.readSessionAt.mockResolvedValueOnce({
      path: "/sessions/live-delete.jsonl",
      leafId: "d1",
      entries: [
        entry("u1"),
        { id: "d1", type: "custom", customType: "brandy-agent-delete", data: { ids: ["u1"] } },
      ],
    });

    await expect(useChat.getState().deleteMessages("live-delete", reply.id)).resolves.toBe(true);

    expect(mocks.deleteMessages).toHaveBeenCalledExactlyOnceWith("live-delete", "a1");
    expect(mocks.readSessionAt).toHaveBeenCalledWith(
      "/sessions/live-delete.jsonl",
      "d1",
      expect.anything(),
    );
    expect(
      useChat
        .getState()
        .items("live-delete")
        .map((item) => item.kind),
    ).toEqual(["deleted"]);
  });

  it("does not delete or restore messages during a run", async () => {
    mocks.startSession.mockResolvedValue(info("busy-delete"));
    await useChat.getState().startNew({ cwd: "/work" });
    useChat.getState().applyEvent({
      sessionId: "busy-delete",
      kind: "event",
      raw: { type: "agent_start" },
    });
    await expect(useChat.getState().deleteMessages("busy-delete", "a1")).resolves.toBe(false);
    await useChat.getState().restoreMessages("busy-delete", ["a1"]);
    expect(mocks.deleteMessages).not.toHaveBeenCalled();
    expect(mocks.restoreMessages).not.toHaveBeenCalled();
  });

  it("slims the context while idle and reads the branch again", async () => {
    mocks.startSession.mockResolvedValue(info("slim"));
    await useChat.getState().startNew({ cwd: "/work" });
    mocks.getEntries.mockResolvedValueOnce({ leafId: "s1" });
    mocks.readSessionAt.mockResolvedValueOnce({
      path: "/sessions/slim.jsonl",
      leafId: "s1",
      entries: [
        entry("u1"),
        {
          id: "s1",
          type: "custom",
          customType: "brandy-agent-slim",
          data: { ids: ["u1"], keep: 2, tools: 3, images: 1, thinking: 2, tokens: 9000 },
        },
      ],
    });
    await expect(useChat.getState().slimContext("slim", 2)).resolves.toBe(true);
    expect(mocks.slimContext).toHaveBeenCalledExactlyOnceWith("slim", 2);
    const rows = useChat.getState().items("slim");
    expect(rows.at(-1)).toMatchObject({
      kind: "slimmed",
      keep: 2,
      slim: { tools: 3, images: 1, thinking: 2, tokens: 9000 },
    });
  });

  it("does not slim the context during a run", async () => {
    mocks.startSession.mockResolvedValue(info("busy-slim"));
    await useChat.getState().startNew({ cwd: "/work" });
    useChat.getState().applyEvent({
      sessionId: "busy-slim",
      kind: "event",
      raw: { type: "agent_start" },
    });
    await expect(useChat.getState().slimContext("busy-slim", 2)).resolves.toBe(false);
    expect(mocks.slimContext).not.toHaveBeenCalled();
  });

  it("does not send a live id when pi has no matching entry", async () => {
    mocks.startSession.mockResolvedValue(info("live-missing"));
    await useChat.getState().startNew({ cwd: "/work" });
    useChat.getState().applyEvent({
      sessionId: "live-missing",
      kind: "event",
      raw: { type: "message_end", message: { role: "user", content: "hi", timestamp: 42 } },
    });
    const liveId = useChat.getState().items("live-missing")[0]!.id;
    mocks.getEntries.mockResolvedValueOnce({ entries: [] });

    await expect(useChat.getState().fork("live-missing", liveId)).resolves.toBe(false);

    expect(mocks.forkSession).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledOnce();
    expect(useChat.getState().sessions["live-missing"]).toMatchObject({
      status: "ready",
      appId: "live-missing",
    });
  });

  it("keeps the session usable when pi rejects a fork", async () => {
    mocks.startSession.mockResolvedValue(info("fork-rejected"));
    await useChat.getState().startNew({ cwd: "/work" });
    mocks.forkSession.mockResolvedValueOnce({
      ...info("fork-rejected"),
      rejected: "Invalid entry ID for forking",
    });

    await expect(useChat.getState().fork("fork-rejected", "entry-1")).rejects.toThrow(
      "Invalid entry ID for forking",
    );

    expect(useChat.getState().sessions["fork-rejected"]).toMatchObject({
      status: "ready",
      appId: "fork-rejected",
      path: "/sessions/fork-rejected.jsonl",
      replacement: undefined,
    });
    expect(mocks.readSession).not.toHaveBeenCalled();
    expect(mocks.closeSession).not.toHaveBeenCalled();
  });

  it("records the selected saved chat, not background or blank chats", async () => {
    mocks.startSession
      .mockResolvedValueOnce({ ...info("a"), file: "/sessions/a.jsonl" })
      .mockResolvedValueOnce({ ...info("b"), file: "/sessions/b.jsonl" });
    const open = (path: string) =>
      useChat.getState().openSummary({ path, title: "Saved", cwd: "/work" });
    await open("/sessions/a.jsonl");
    await open("/sessions/b.jsonl");
    expect(localStorage.getItem("brandy-agent:last-session")).toBe("/sessions/b.jsonl");

    useChat.getState().setActive("a");
    expect(localStorage.getItem("brandy-agent:last-session")).toBe("/sessions/a.jsonl");

    // A history chat that finishes opening in the background does not
    // replace the selection.
    const background = Promise.withResolvers<SessionInfo>();
    mocks.startSession.mockReturnValueOnce(background.promise);
    const opening = open("/sessions/c.jsonl");
    useChat.getState().setActive("a");
    background.resolve({ ...info("c"), file: "/sessions/c.jsonl" });
    await opening;
    expect(localStorage.getItem("brandy-agent:last-session")).toBe("/sessions/a.jsonl");

    // A blank new chat has no file yet.
    mocks.startSession.mockResolvedValueOnce({ ...info("blank"), file: "/sessions/blank.jsonl" });
    await useChat.getState().startNew({ cwd: "/work" });
    expect(useChat.getState().activeKey).toBe("blank");
    expect(localStorage.getItem("brandy-agent:last-session")).toBe("/sessions/a.jsonl");
    useChat.getState().applyEvent({
      sessionId: "blank",
      kind: "event",
      raw: { type: "message_end", message: { role: "assistant", content: [], timestamp: 5 } },
    });
    expect(localStorage.getItem("brandy-agent:last-session")).toBe("/sessions/blank.jsonl");

    useChat.getState().setActive("a");
    mocks.forkSession.mockResolvedValueOnce({ ...info("a"), file: "/sessions/a-fork.jsonl" });
    await useChat.getState().fork("a", "entry-1");
    expect(localStorage.getItem("brandy-agent:last-session")).toBe("/sessions/a-fork.jsonl");
  });

  async function openSaved(id: string) {
    mocks.startSession.mockResolvedValueOnce(info(id));
    await useChat.getState().openSummary({
      path: `/sessions/${id}.jsonl`,
      title: "Saved",
      cwd: "/work",
    });
  }

  const lastChat = () => localStorage.getItem("brandy-agent:last-session");

  it("clears the restore target when the only saved chat closes", async () => {
    await openSaved("close-only");
    expect(lastChat()).toBe("/sessions/close-only.jsonl");
    await useChat.getState().close("close-only");
    expect(useChat.getState().activeKey).toBeNull();
    expect(lastChat()).toBeNull();
  });

  it("records the saved replacement when the selected chat closes", async () => {
    await openSaved("close-replacement");
    await openSaved("close-selected");
    await useChat.getState().close("close-selected");
    expect(useChat.getState().activeKey).toBe("close-replacement");
    expect(lastChat()).toBe("/sessions/close-replacement.jsonl");
  });

  it("clears a closed restore target but preserves it when only the blank chat closes", async () => {
    await openSaved("close-saved");
    mocks.startSession.mockResolvedValueOnce(info("close-blank"));
    await useChat.getState().startNew({ cwd: "/work" });
    expect(lastChat()).toBe("/sessions/close-saved.jsonl");
    await useChat.getState().close("close-blank");
    expect(lastChat()).toBe("/sessions/close-saved.jsonl");

    mocks.startSession.mockResolvedValueOnce(info("close-blank-replacement"));
    await useChat.getState().startNew({ cwd: "/work" });
    useChat.getState().setActive("close-saved");
    await useChat.getState().close("close-saved");
    expect(useChat.getState().activeKey).toBe("close-blank-replacement");
    expect(lastChat()).toBeNull();
  });

  it("preserves a new saved selection made during a delayed close", async () => {
    await openSaved("close-pending");
    const closing = Promise.withResolvers<void>();
    mocks.closeSession.mockReturnValueOnce(closing.promise);
    const pending = useChat.getState().close("close-pending");
    try {
      await openSaved("close-new-selection");
      expect(lastChat()).toBe("/sessions/close-new-selection.jsonl");
      expect(useChat.getState().sessions["close-pending"]).toBeDefined();
    } finally {
      closing.resolve();
      await pending;
    }
    expect(useChat.getState().activeKey).toBe("close-new-selection");
    expect(lastChat()).toBe("/sessions/close-new-selection.jsonl");
  });

  it("preserves the restore target when an unrelated chat closes", async () => {
    await openSaved("close-unrelated");
    await openSaved("close-kept");
    mocks.startSession.mockResolvedValueOnce(info("close-other-blank"));
    await useChat.getState().startNew({ cwd: "/work" });
    await useChat.getState().close("close-unrelated");
    expect(useChat.getState().activeKey).toBe("close-other-blank");
    expect(lastChat()).toBe("/sessions/close-kept.jsonl");
    await useChat.getState().close("close-kept");
    expect(lastChat()).toBeNull();
  });

  it.each(["fork", "clone"] as const)(
    "clears the current file when %s changes the path during a delayed close",
    async (action) => {
      const id = `close-${action}`;
      const file = `/sessions/${action}-destination.jsonl`;
      await openSaved(id);
      const closing = Promise.withResolvers<void>();
      mocks.closeSession.mockReturnValueOnce(closing.promise);
      const pending = useChat.getState().close(id);
      try {
        if (action === "fork") {
          mocks.forkSession.mockResolvedValueOnce({ ...info(id), file });
          await useChat.getState().fork(id, "entry-1");
        } else {
          mocks.cloneSession.mockResolvedValueOnce({ ...info(id), file });
          await useChat.getState().clone(id);
        }
        expect(lastChat()).toBe(file);
      } finally {
        closing.resolve();
        await pending;
      }
      expect(lastChat()).toBeNull();
    },
  );

  it("does not rewrite the last chat when startup restores it", async () => {
    localStorage.setItem("brandy-agent:last-session", "/sessions/restored.jsonl");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    try {
      mocks.startSession.mockResolvedValueOnce({
        ...info("restored"),
        file: "/sessions/restored.jsonl",
      });
      await useChat.getState().openSummary({
        path: "/sessions/restored.jsonl",
        title: "Saved",
        cwd: "/work",
      });
      useChat.getState().applyEvent({
        sessionId: "restored",
        kind: "event",
        raw: { type: "agent_start" },
      });
      expect(setItem).not.toHaveBeenCalledWith("brandy-agent:last-session", expect.anything());
    } finally {
      setItem.mockRestore();
    }
  });

  it("keeps the current chat when another chat closes", async () => {
    for (const id of ["a", "b", "c"]) {
      mocks.startSession.mockResolvedValueOnce(info(id));
      await useChat.getState().startNew({ cwd: "/work" });
    }
    useChat.getState().setActive("b");
    await useChat.getState().close("c");
    expect(useChat.getState().activeKey).toBe("b");

    await useChat.getState().close("b");
    expect(useChat.getState().activeKey).toBe("a");
  });

  it("keeps a chat selected while an earlier close was pending", async () => {
    for (const id of ["a", "b", "c"]) {
      mocks.startSession.mockResolvedValueOnce(info(id));
      await useChat.getState().startNew({ cwd: "/work" });
    }
    useChat.getState().setActive("a");
    const closing = Promise.withResolvers<void>();
    mocks.closeSession.mockReturnValueOnce(closing.promise);
    const pending = useChat.getState().close("a");
    useChat.getState().setActive("c");
    closing.resolve();
    await pending;
    expect(useChat.getState().activeKey).toBe("c");
    expect(useChat.getState().sessions.a).toBeUndefined();
  });

  it("clears pending requests when pi exits", async () => {
    mocks.startSession.mockResolvedValue(info("exit-dialog"));
    await useChat.getState().startNew({ cwd: "/work" });
    useChat.getState().applyEvent({
      sessionId: "exit-dialog",
      kind: "extension-ui",
      raw: { type: "extension_ui_request", id: "d1", method: "confirm", title: "Run?" },
    });
    expect(useChat.getState().sessions["exit-dialog"]?.dialogs).toHaveLength(1);
    useChat.getState().applyEvent({ sessionId: "exit-dialog", kind: "status", status: "exited" });
    expect(useChat.getState().sessions["exit-dialog"]).toMatchObject({
      status: "exited",
      dialogs: [],
    });
  });

  it("keeps terminal status when a delayed ready arrives for the same session", async () => {
    mocks.startSession.mockResolvedValue(info("synthetic-terminal"));
    await useChat.getState().startNew({ cwd: "/work" });
    const apply = (ev: Event) => useChat.getState().applyEvent(ev);
    apply({ sessionId: "synthetic-terminal", kind: "status", status: "exited" });
    expect(useChat.getState().sessions["synthetic-terminal"]?.status).toBe("exited");
    apply({ sessionId: "synthetic-terminal", kind: "status", status: "ready" });
    expect(useChat.getState().sessions["synthetic-terminal"]?.status).toBe("exited");
  });

  it("shows ready after reopening an exited chat as a new session", async () => {
    const path = "/sessions/synthetic-reopened.jsonl";
    mocks.startSession
      .mockResolvedValueOnce({ ...info("synthetic-old"), file: path })
      .mockResolvedValueOnce({ ...info("synthetic-new"), file: path });
    const open = () => useChat.getState().openSummary({ path, title: "Saved", cwd: "/work" });
    await open();
    expect(useChat.getState().sessions["synthetic-old"]?.status).toBe("ready");
    useChat.getState().applyEvent({ sessionId: "synthetic-old", kind: "status", status: "exited" });
    await useChat.getState().close("synthetic-old");
    await open();
    useChat.getState().applyEvent({ sessionId: "synthetic-new", kind: "status", status: "ready" });
    expect(useChat.getState().sessions["synthetic-new"]).toMatchObject({ status: "ready", path });
  });

  it("shows text, then the approval, then the exit in the order pi sent them", async () => {
    mocks.startSession.mockResolvedValue(info("ordered"));
    await useChat.getState().startNew({ cwd: "/work" });
    const apply = (ev: Event) => useChat.getState().applyEvent(ev);
    apply({ sessionId: "ordered", kind: "event", raw: { type: "agent_start" } });
    apply({ sessionId: "ordered", kind: "text", contentIndex: 0, delta: "Writing the " });
    apply({ sessionId: "ordered", kind: "text", contentIndex: 0, delta: "file" });
    apply({
      sessionId: "ordered",
      kind: "extension-ui",
      raw: { type: "extension_ui_request", id: "a1", method: "confirm", title: "Allow?" },
    });
    const asking = useChat.getState().sessions["ordered"];
    expect(asking?.live?.blocks[0]).toEqual({ kind: "text", text: "Writing the file" });
    expect(asking?.dialogs.map((d) => d.id)).toEqual(["a1"]);
    expect(asking).toMatchObject({ status: "ready", streaming: true });

    apply({ sessionId: "ordered", kind: "status", status: "exited", error: "exit status 3" });
    const exited = useChat.getState().sessions["ordered"];
    expect(exited).toMatchObject({
      status: "exited",
      streaming: false,
      dialogs: [],
      error: "exit status 3",
    });
    expect(exited?.live?.blocks[0]).toEqual({ kind: "text", text: "Writing the file" });
  });

  it("does not notify for a tool-call delta that changes nothing it shows", async () => {
    mocks.startSession.mockResolvedValue(info("args"));
    await useChat.getState().startNew({ cwd: "/work" });
    const apply = (ev: Event) => useChat.getState().applyEvent(ev);
    const update = (chunk: Record<string, unknown>, usage?: Record<string, unknown>) =>
      apply({
        sessionId: "args",
        kind: "event",
        raw: { type: "message_update", usage, assistantMessageEvent: chunk },
      });
    apply({
      sessionId: "args",
      kind: "event",
      raw: { type: "message_start", message: { role: "assistant", content: [] } },
    });
    update(
      { type: "toolcall_start", contentIndex: 0, id: "t1", toolName: "write" },
      { input: 5, output: 1 },
    );
    const notified = vi.fn();
    const unsubscribe = useChat.subscribe(notified);
    try {
      // The same usage in a new object, as pi sends it with every delta.
      update(
        { type: "toolcall_delta", contentIndex: 0, delta: '{"path"' },
        { input: 5, output: 1 },
      );
      update({ type: "toolcall_delta", contentIndex: 0, delta: ':"a"}' });
      expect(notified).not.toHaveBeenCalled();

      update({ type: "toolcall_delta", contentIndex: 0, delta: "" }, { input: 5, output: 9 });
      expect(notified).toHaveBeenCalledOnce();
      expect(useChat.getState().sessions["args"]?.live?.usage).toMatchObject({ output: 9 });
    } finally {
      unsubscribe();
    }
  });

  it("clears pending requests when a replacement leaves pi in an unknown state", async () => {
    mocks.startSession.mockResolvedValue(info("lost-dialog"));
    await useChat.getState().startNew({ cwd: "/work" });
    useChat.getState().applyEvent({
      sessionId: "lost-dialog",
      kind: "extension-ui",
      raw: { type: "extension_ui_request", id: "d1", method: "confirm", title: "Run?" },
    });
    mocks.cloneSession.mockRejectedValueOnce(new Error("timed out"));
    await expect(useChat.getState().clone("lost-dialog")).rejects.toThrow("timed out");
    expect(useChat.getState().sessions["lost-dialog"]).toMatchObject({
      status: "error",
      appId: undefined,
      dialogs: [],
    });
  });
});

describe("early events for unknown sessions", () => {
  it("drops events for an unknown id when no start is in flight", () => {
    const before = useChat.getState();
    useChat.getState().applyEvent(statusEvent("from-before-reload", "a"));
    expect(useChat.getState()).toBe(before);
    expect(useChat.getState().orphan).toEqual({});
  });

  it("caps the buffer per id while a start is in flight and purges it once the start settles", async () => {
    const start = Promise.withResolvers<SessionInfo>();
    mocks.startSession.mockReturnValue(start.promise);
    const opening = useChat.getState().startNew({ cwd: "/work" });

    for (let i = 0; i < 300; i++) {
      useChat.getState().applyEvent(statusEvent("foreign", String(i)));
    }
    expect(useChat.getState().orphan["foreign"]).toHaveLength(256);

    start.resolve(info("own-1"));
    await opening;
    expect(useChat.getState().orphan).toEqual({});
    expect(useChat.getState().sessions["own-1"]?.statuses).toEqual({});
  });

  it("keeps buffering until a resumed session is adopted after its transcript read", async () => {
    const read = Promise.withResolvers<{ entries: []; name: string }>();
    mocks.readSession.mockReturnValue(read.promise);
    const start = Promise.withResolvers<SessionInfo>();
    mocks.startSession.mockReturnValue(start.promise);
    const opening = useChat
      .getState()
      .openSummary({ path: "/sessions/resumed-1.jsonl", title: "Resumed", cwd: "/work" });

    // openSummary awaited the start first, so it has resumed (and is now
    // waiting on the transcript read) by the time this await returns.
    start.resolve(info("resumed-1"));
    await start.promise;
    expect(useChat.getState().sessions["resumed-1"]).toBeUndefined();
    useChat.getState().applyEvent(statusEvent("resumed-1", "early"));
    expect(useChat.getState().orphan["resumed-1"]).toHaveLength(1);

    read.resolve({ entries: [], name: "" });
    await opening;
    await Promise.resolve();
    expect(useChat.getState().sessions["resumed-1"]?.statuses).toEqual({ probe: "early" });
    expect(useChat.getState().orphan).toEqual({});
  });

  it("counts the events dropped past the cap and shows a notice on the adopted session", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const start = Promise.withResolvers<SessionInfo>();
      mocks.startSession.mockReturnValue(start.promise);
      const opening = useChat.getState().startNew({ cwd: "/work" });
      for (let i = 0; i < 300; i++) {
        useChat.getState().applyEvent(statusEvent("crowded-1", String(i)));
      }
      start.resolve(info("crowded-1"));
      await opening;
      await Promise.resolve();
      const session = useChat.getState().sessions["crowded-1"];
      expect(session?.droppedEarlyEvents).toBe(44);
      // The kept events replay in order, so the status is the last kept one.
      expect(session?.statuses).toEqual({ probe: "255" });
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]?.[0]).toContain("dropped 44 events of session crowded-1");
    } finally {
      warn.mockRestore();
    }
  });

  it("forgets drop counts once no start is in flight", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const first = Promise.withResolvers<SessionInfo>();
      mocks.startSession.mockReturnValueOnce(first.promise);
      const openingFirst = useChat.getState().startNew({ cwd: "/work" });
      for (let i = 0; i < 300; i++) {
        useChat.getState().applyEvent(statusEvent("reused-1", String(i)));
      }
      first.resolve(info("own-2"));
      await openingFirst;

      // A later start that gets the same id must not inherit the old count.
      mocks.startSession.mockResolvedValueOnce(info("reused-1"));
      await useChat.getState().startNew({ cwd: "/work" });
      expect(useChat.getState().sessions["reused-1"]?.droppedEarlyEvents).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("shows no notice when every early event fit", async () => {
    const start = Promise.withResolvers<SessionInfo>();
    mocks.startSession.mockReturnValue(start.promise);
    const opening = useChat.getState().startNew({ cwd: "/work" });
    useChat.getState().applyEvent(statusEvent("roomy-1", "a"));
    start.resolve(info("roomy-1"));
    await opening;
    expect(useChat.getState().sessions["roomy-1"]?.droppedEarlyEvents).toBeUndefined();
  });

  it("stops buffering after a start fails", async () => {
    mocks.startSession.mockRejectedValue(new Error("pi failed"));
    await useChat.getState().startNew({ cwd: "/work" });

    useChat.getState().applyEvent(statusEvent("unknown-after-error", "a"));
    expect(useChat.getState().orphan).toEqual({});
  });

  it("stops buffering after a late start whose tab was closed", async () => {
    const start = Promise.withResolvers<SessionInfo>();
    mocks.startSession.mockReturnValue(start.promise);
    const opening = useChat.getState().startNew({ cwd: "/work" });
    await useChat.getState().close(Object.keys(useChat.getState().sessions)[0]!);
    useChat.getState().applyEvent(statusEvent("late-2", "a"));

    start.resolve(info("late-2"));
    await opening;
    expect(mocks.closeSession).toHaveBeenCalledWith("late-2");
    expect(useChat.getState().orphan).toEqual({});

    useChat.getState().applyEvent(statusEvent("unknown-after-late", "a"));
    expect(useChat.getState().orphan).toEqual({});
  });

  it("keeps buffering until every concurrent start settles", async () => {
    const first = Promise.withResolvers<SessionInfo>();
    const second = Promise.withResolvers<SessionInfo>();
    mocks.startSession.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const openingFirst = useChat.getState().startNew({ cwd: "/work" });
    const openingSecond = useChat.getState().startNew({ cwd: "/work" });

    first.resolve(info("first-1"));
    await openingFirst;
    useChat.getState().applyEvent(statusEvent("second-1", "early"));
    useChat.getState().applyEvent(statusEvent("stranger", "a"));
    expect(Object.keys(useChat.getState().orphan).sort()).toEqual(["second-1", "stranger"]);

    second.resolve(info("second-1"));
    await openingSecond;
    await Promise.resolve();
    expect(useChat.getState().sessions["second-1"]?.statuses).toEqual({ probe: "early" });
    expect(useChat.getState().orphan).toEqual({});
  });
});

describe("session titles", () => {
  afterEach(() => setLocale("en"));

  function userEnd(sessionId: string, content: unknown): Event {
    return {
      sessionId,
      kind: "event",
      raw: { type: "message_end", message: { role: "user", content, timestamp: 1 } },
    };
  }

  function title(key: string): string {
    return sessionTitle(useChat.getState().sessions[key]!);
  }

  it("shows New chat in the UI language until the first user message, then that message", async () => {
    setLocale("zh");
    const start = Promise.withResolvers<SessionInfo>();
    mocks.startSession.mockReturnValueOnce(start.promise);
    const starting = useChat.getState().startNew({ cwd: "/work" });
    const tempKey = useChat.getState().activeKey!;
    expect(useChat.getState().sessions[tempKey]?.name).toBe("");
    expect(title(tempKey)).toBe("新对话");
    start.resolve({ ...info("title-new"), name: "" });
    await starting;
    expect(title("title-new")).toBe("新对话");

    useChat.getState().applyEvent(userEnd("title-new", "  Fix   the\nbuild "));
    expect(title("title-new")).toBe("Fix the build");
    useChat.getState().applyEvent(userEnd("title-new", "Second message"));
    expect(title("title-new")).toBe("Fix the build");
  });

  it("skips an image-only first prompt", async () => {
    mocks.startSession.mockResolvedValue({ ...info("title-image"), name: "" });
    await useChat.getState().startNew({ cwd: "/work" });
    useChat
      .getState()
      .applyEvent(userEnd("title-image", [{ type: "image", data: "AAAA", mimeType: "image/png" }]));
    expect(title("title-image")).toBe("New chat");
    useChat.getState().applyEvent(userEnd("title-image", [{ type: "text", text: "Describe it" }]));
    expect(title("title-image")).toBe("Describe it");
  });

  it("falls back to the first message when an extension clears the name", async () => {
    mocks.startSession.mockResolvedValue({ ...info("title-clear"), name: "" });
    await useChat.getState().startNew({ cwd: "/work" });
    useChat.getState().applyEvent(userEnd("title-clear", "Fix the build"));
    useChat.getState().applyEvent({
      sessionId: "title-clear",
      kind: "event",
      raw: { type: "session_info_changed", name: "Release prep" },
    });
    expect(title("title-clear")).toBe("Release prep");

    // pi's getSessionName is undefined for a cleared name, so the key is absent.
    useChat.getState().applyEvent({
      sessionId: "title-clear",
      kind: "event",
      raw: { type: "session_info_changed" },
    });
    expect(useChat.getState().sessions["title-clear"]?.name).toBe("");
    expect(title("title-clear")).toBe("Fix the build");
  });

  it("shows the list title for an opened session and keeps the file's first message after a tree move", async () => {
    const path = "/sessions/branches.jsonl";
    mocks.readSession.mockResolvedValue({
      entries: [
        { id: "a", type: "message", role: "user", message: { role: "user", content: "A" } },
      ],
      name: "",
      firstMessage: "A",
    });
    mocks.startSession.mockResolvedValue({ ...info("title-open"), name: "", file: path });
    await useChat.getState().openSummary({ path, title: "A", cwd: "/work" });
    expect(useChat.getState().sessions["title-open"]?.name).toBe("");
    expect(title("title-open")).toBe("A");

    mocks.readSessionAt.mockResolvedValue({
      entries: [
        { id: "b", type: "message", role: "user", message: { role: "user", content: "B" } },
      ],
      name: "",
      firstMessage: "A",
    });
    await useChat.getState().refreshTranscript("title-open", "b");
    expect(useChat.getState().sessions["title-open"]?.entries[0]?.id).toBe("b");
    expect(title("title-open")).toBe("A");
  });

  it("takes pi's name after a fork, also when the fork is unnamed", async () => {
    mocks.startSession.mockResolvedValue({ ...info("title-fork"), name: "Old name" });
    await useChat.getState().startNew({ cwd: "/work" });
    expect(title("title-fork")).toBe("Old name");
    mocks.forkSession.mockResolvedValueOnce({
      ...info("title-fork"),
      name: "",
      file: "/sessions/fork.jsonl",
    });
    mocks.readSession.mockResolvedValueOnce({ entries: [], name: "", firstMessage: "First ask" });

    await expect(useChat.getState().fork("title-fork", "entry-1")).resolves.toBe(true);

    expect(useChat.getState().sessions["title-fork"]?.name).toBe("");
    expect(title("title-fork")).toBe("First ask");
  });
});

describe("queued messages and retries", () => {
  async function streaming(id: string) {
    mocks.startSession.mockResolvedValueOnce(info(id));
    await useChat.getState().startNew({ cwd: "/work" });
    useChat.getState().applyEvent({ sessionId: id, kind: "event", raw: { type: "agent_start" } });
  }
  const event = (sessionId: string, raw: Record<string, unknown>): Event => ({
    sessionId,
    kind: "event",
    raw,
  });

  it("moves every queued message before the current draft", async () => {
    await streaming("take-queue");
    useChat
      .getState()
      .applyEvent(
        event("take-queue", { type: "queue_update", steering: ["steer1"], followUp: ["follow1"] }),
      );
    useChat.getState().setDraft("take-queue", "current draft");
    mocks.clearQueue.mockResolvedValueOnce({ steering: ["steer1"], followUp: ["follow1"] });
    await useChat.getState().takeQueue("take-queue");
    expect(mocks.clearQueue).toHaveBeenCalledExactlyOnceWith("take-queue");
    const s = useChat.getState().sessions["take-queue"]!;
    expect(s.draft).toBe("steer1\n\nfollow1\n\ncurrent draft");
    expect(s.queues).toEqual({ steering: [], followUp: [] });
    expect(localStorage.getItem("brandy-agent:draft:/sessions/take-queue.jsonl")).toBe(
      "steer1\n\nfollow1\n\ncurrent draft",
    );
    expect(mocks.abortSession).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("Queued messages moved to the composer");
  });

  it("takes the queue back before it aborts, even when the local queue looks empty", async () => {
    await streaming("stop-queue");
    // pi queued a prompt whose queue_update has not arrived yet.
    mocks.clearQueue.mockResolvedValueOnce({ steering: ["late"], followUp: [] });
    await useChat.getState().stop("stop-queue");
    expect(mocks.clearQueue).toHaveBeenCalledWith("stop-queue");
    expect(mocks.abortSession).toHaveBeenCalledWith("stop-queue");
    expect(mocks.clearQueue.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.abortSession.mock.invocationCallOrder[0]!,
    );
    expect(useChat.getState().sessions["stop-queue"]?.draft).toBe("late");
  });

  it("still aborts when pi cannot return the queue", async () => {
    await streaming("stop-fails");
    mocks.clearQueue.mockRejectedValueOnce(new Error("timed out"));
    await useChat.getState().stop("stop-fails");
    expect(mocks.abortSession).toHaveBeenCalledWith("stop-fails");
    expect(toast.error).toHaveBeenCalledWith("Could not move queued messages to the composer", {
      description: "timed out",
    });
  });

  it("only aborts when pi is not streaming", async () => {
    mocks.startSession.mockResolvedValueOnce(info("stop-idle"));
    await useChat.getState().startNew({ cwd: "/work" });
    await useChat.getState().stop("stop-idle");
    expect(mocks.clearQueue).not.toHaveBeenCalled();
    expect(mocks.abortSession).toHaveBeenCalledWith("stop-idle");
  });

  it("stops a retry without showing Retry cancelled as an error", async () => {
    await streaming("retry-stop");
    useChat.getState().applyEvent(
      event("retry-stop", {
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 2000,
        errorMessage: "529",
      }),
    );
    await useChat.getState().abortRetry("retry-stop");
    expect(mocks.abortRetry).toHaveBeenCalledExactlyOnceWith("retry-stop");
    expect(useChat.getState().sessions["retry-stop"]?.retryCancelling).toBe(true);
    useChat.getState().applyEvent(
      event("retry-stop", {
        type: "auto_retry_end",
        success: false,
        finalError: "Retry cancelled",
      }),
    );
    expect(useChat.getState().sessions["retry-stop"]).toMatchObject({
      retry: undefined,
      error: undefined,
    });
  });

  it("shows Retry cancelled when the user did not cancel, and keeps retrying state if the cancel fails", async () => {
    await streaming("retry-fail");
    const start = event("retry-fail", {
      type: "auto_retry_start",
      attempt: 1,
      maxAttempts: 3,
      delayMs: 2000,
    });
    useChat.getState().applyEvent(start);
    mocks.abortRetry.mockRejectedValueOnce(new Error("no session"));
    await useChat.getState().abortRetry("retry-fail");
    expect(useChat.getState().sessions["retry-fail"]?.retryCancelling).toBeUndefined();
    expect(toast.error).toHaveBeenCalledWith("no session");
    useChat.getState().applyEvent(
      event("retry-fail", {
        type: "auto_retry_end",
        success: false,
        finalError: "Retry cancelled",
      }),
    );
    expect(useChat.getState().sessions["retry-fail"]?.error).toBe("Retry cancelled");
  });

  it("does not send Stop retrying once the attempt is running", async () => {
    await streaming("retry-late");
    useChat
      .getState()
      .applyEvent(
        event("retry-late", { type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 0 }),
      );
    await useChat.getState().abortRetry("retry-late");
    expect(mocks.abortRetry).not.toHaveBeenCalled();
    expect(useChat.getState().sessions["retry-late"]?.retryCancelling).toBeUndefined();
  });

  it("shows no error when Stop ends a running retry attempt", async () => {
    await streaming("retry-run-stop");
    useChat.getState().applyEvent(
      event("retry-run-stop", {
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 0,
      }),
    );
    await useChat.getState().stop("retry-run-stop");
    expect(mocks.abortSession).toHaveBeenCalledWith("retry-run-stop");
    expect(useChat.getState().sessions["retry-run-stop"]?.retryCancelling).toBe(true);
    useChat.getState().applyEvent(
      event("retry-run-stop", {
        type: "auto_retry_end",
        success: false,
        finalError: "Retry cancelled",
      }),
    );
    expect(useChat.getState().sessions["retry-run-stop"]).toMatchObject({
      retry: undefined,
      error: undefined,
    });
  });

  it("drops the queue and the retry when pi exits", async () => {
    await streaming("exit-queue");
    useChat
      .getState()
      .applyEvent(event("exit-queue", { type: "queue_update", steering: ["a"], followUp: [] }));
    useChat
      .getState()
      .applyEvent(
        event("exit-queue", { type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 1 }),
      );
    useChat.getState().applyEvent({ sessionId: "exit-queue", kind: "status", status: "exited" });
    expect(useChat.getState().sessions["exit-queue"]).toMatchObject({
      status: "exited",
      queues: { steering: [], followUp: [] },
      retry: undefined,
    });
  });

  it("ignores queue and retry events after the session closed", async () => {
    await streaming("late-queue");
    await useChat.getState().close("late-queue");
    useChat
      .getState()
      .applyEvent(event("late-queue", { type: "queue_update", steering: ["a"], followUp: [] }));
    useChat
      .getState()
      .applyEvent(
        event("late-queue", { type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 1 }),
      );
    expect(useChat.getState().sessions["late-queue"]).toBeUndefined();
    expect(useChat.getState().orphan["late-queue"]).toBeUndefined();
  });

  it("removes the stored draft of a deleted session file", () => {
    localStorage.setItem("brandy-agent:draft:/sessions/gone.jsonl", "unsent");
    localStorage.setItem("brandy-agent:draft:/sessions/kept.jsonl", "keep");
    discardDraft("/sessions/gone.jsonl");
    expect(localStorage.getItem("brandy-agent:draft:/sessions/gone.jsonl")).toBeNull();
    expect(localStorage.getItem("brandy-agent:draft:/sessions/kept.jsonl")).toBe("keep");
  });
});

describe("streamed events on a long history", () => {
  // Reads of settled entries while streaming text, thinking, and a tool run.
  // The work per event must not grow with the history.
  function readsFor(turns: number) {
    const { entries, reads } = countingEntries(longHistory(turns));
    useChat.setState({ sessions: { s: chatSession({ key: "s", appId: "s", entries }) } });
    const apply = (ev: Event) => useChat.getState().applyEvent(ev);
    apply({ sessionId: "s", kind: "thinking", contentIndex: 0, delta: "Considering" });
    apply({ sessionId: "s", kind: "text", contentIndex: 1, delta: "Running it" });
    for (const raw of [toolStart("live"), toolUpdate("live", "partial"), toolEnd("live", "done")]) {
      apply({ sessionId: "s", kind: "event", raw });
    }
    expect(useChat.getState().sessions.s?.runs.live).toMatchObject({ running: false });
    return reads();
  }

  it("reads as many entries on 2,000 turns as on 50", () => {
    expect(readsFor(2000)).toBe(readsFor(50));
  });
});

describe("compaction", () => {
  const usage = { tokens: 190000, contextWindow: 200000, percent: 95 };
  const unknown = { tokens: null, contextWindow: 200000, percent: null };

  function patch(id: string, change: Record<string, unknown>) {
    useChat.setState((state) => ({
      sessions: { ...state.sessions, [id]: { ...state.sessions[id]!, ...change } },
    }));
  }

  function event(id: string, raw: Record<string, unknown>) {
    useChat.getState().applyEvent({ sessionId: id, kind: "event", raw });
  }

  it("clears a reply error and the stale context size after a manual compaction", async () => {
    await pagedSession("cp-1", ["a"]);
    patch("cp-1", {
      error: "prompt is too long",
      errorSource: "reply",
      stats: { contextUsage: usage },
    });
    mocks.compactSession.mockResolvedValue({ summary: "s" });
    mocks.getStats.mockResolvedValue({ contextUsage: unknown });

    await expect(useChat.getState().compact("cp-1")).resolves.toBe("compacted");

    const s = useChat.getState().sessions["cp-1"]!;
    expect(s.error).toBeUndefined();
    expect(s.stats?.contextUsage).toEqual(unknown);
    expect(mocks.getStats).toHaveBeenLastCalledWith("cp-1");
    expect(mocks.compactSession).toHaveBeenLastCalledWith("cp-1", "");
  });

  it("passes the focus to pi's compact command", async () => {
    await pagedSession("cp-4", ["a"]);
    mocks.compactSession.mockResolvedValue({ summary: "s" });
    await expect(useChat.getState().compact("cp-4", "keep the tests")).resolves.toBe("compacted");
    expect(mocks.compactSession).toHaveBeenLastCalledWith("cp-4", "keep the tests");
  });

  it("keeps an error compaction does not fix", async () => {
    await pagedSession("cp-2", ["a"]);
    patch("cp-2", { error: "ext.ts: boom" });
    mocks.compactSession.mockResolvedValue({});
    await useChat.getState().compact("cp-2");
    expect(useChat.getState().sessions["cp-2"]?.error).toBe("ext.ts: boom");
  });

  it("names the outcome of a refused or timed-out compaction", async () => {
    await pagedSession("cp-3", ["a"]);
    mocks.compactSession.mockRejectedValueOnce(new Error("pi compact: Already compacted"));
    await expect(useChat.getState().compact("cp-3")).resolves.toBe("reported");
    mocks.compactSession.mockRejectedValueOnce(
      new Error("pi compact timed out after 3m0s: context deadline exceeded"),
    );
    await expect(useChat.getState().compact("cp-3")).resolves.toBe("timeout");
    mocks.compactSession.mockRejectedValueOnce(new Error("session not found"));
    await expect(useChat.getState().compact("cp-3")).rejects.toThrow("session not found");
    await expect(useChat.getState().compact("missing")).resolves.toBe("no-session");
  });

  it("refreshes the stats after an automatic compaction", async () => {
    await pagedSession("cp-4", ["a"]);
    mocks.getStats.mockClear();
    event("cp-4", {
      type: "compaction_end",
      reason: "threshold",
      result: { summary: "s", tokensBefore: 10 },
    });
    expect(mocks.getStats).toHaveBeenCalledWith("cp-4");
  });

  it("dismisses the error banner without closing the session", async () => {
    await pagedSession("cp-5", ["a"]);
    patch("cp-5", { error: "e", errorSource: "reply" });
    useChat.getState().dismissError("cp-5");
    const s = useChat.getState().sessions["cp-5"]!;
    expect(s.error).toBeUndefined();
    expect(s.status).not.toBe("exited");
    expect(mocks.closeSession).not.toHaveBeenCalled();
  });

  it("reads the newest page after a run in which pi removed a live reply from the context", async () => {
    await pagedSession("cp-6", ["a"]);
    event("cp-6", {
      type: "message_end",
      message: {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: "e",
        timestamp: 9,
      },
    });
    event("cp-6", {
      type: "entry_appended",
      entry: { id: "x", type: "context_edit", targetId: "b", replacement: null },
    });
    const written = [
      entry("a"),
      { id: "b", type: "message", role: "assistant", message: { role: "assistant", content: [] } },
      { id: "x", type: "context_edit", targetId: "b", replacement: null },
    ];
    mocks.readSessionAt.mockResolvedValue({ entries: written, name: "", firstMessage: "" });
    mocks.readSessionAt.mockClear();
    event("cp-6", { type: "agent_settled" });
    await vi.waitFor(() =>
      expect(ids(useChat.getState().sessions["cp-6"]!.entries)).toEqual(["a", "b", "x"]),
    );
    expect(mocks.readSessionAt).toHaveBeenCalledWith(
      "/sessions/cp-6.jsonl",
      "",
      expect.any(AbortSignal),
    );
    expect(useChat.getState().sessions["cp-6"]?.rereadAfterRun).toBeUndefined();
  });

  it("drops the read when the history changed meanwhile and reads after the next run", async () => {
    await pagedSession("cp-7", ["a"]);
    patch("cp-7", { rereadAfterRun: true });
    const pending = deferred<unknown>();
    mocks.readSessionAt.mockReturnValueOnce(pending.promise);
    event("cp-7", { type: "agent_settled" });
    event("cp-7", {
      type: "message_end",
      message: { role: "user", content: "next", timestamp: 3 },
    });
    pending.resolve({ entries: [entry("a")], name: "", firstMessage: "" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const s = useChat.getState().sessions["cp-7"]!;
    expect(s.entries).toHaveLength(2);
    expect(s.rereadAfterRun).toBe(true);
  });
});
