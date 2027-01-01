import { Channel, isMyGo } from "mygo-runtime";

import {
  Agent,
  Auth,
  PiConfig,
  Desktop,
  Files,
  Git,
  MCP,
  Sessions,
  events,
  type AddRequest,
  type AddWorktreeResult,
  type AvailableModel,
  type CommitResult,
  type CompactAtResult,
  type Bootstrap,
  type Companion,
  type Cursor,
  type Diagnostics,
  type ApprovalGrants,
  type Entry,
  type Event,
  type Exit,
  type FileHunks,
  type FileView,
  type Grant,
  type Hit,
  type Info,
  type List as CompanionList,
  type Listing,
  type ListModelsRequest,
  type ListModelsResult,
  type MenuCommand,
  type Model,
  type Output,
  type Page,
  type PiStatus,
  type Preferences,
  type PromptRequest,
  type QueuedMessages,
  type ReviewRequest,
  type ReviewStarted,
  type SaveRequest,
  type ProviderInput,
  type SearchHit,
  type Snapshot as PiConfigSnapshot,
  type SessionInfo,
  type SpeechChunk,
  type SpeechRequest,
  type SpeechResult,
  type SpeechSessionResult,
  type SpeechVoicesResult,
  type StartRequest,
  type Status,
  type Summary,
  type ThinkingOffResult,
  type Transcript,
  type UIResponse,
  type Workspace,
  type Worktree,
} from "../mygo";
import { SLIM_STATUS } from "./context-slim";
import { REVIEW_ENTRY, REVIEW_RESULT_ENTRY, REVIEW_STATUS } from "./review";
import { t } from "./i18n";
import { pathName } from "./paths";
import { PLAN_CANDIDATE_STATUS, PLAN_EXECUTE_ENTRY, PLAN_STATUS } from "./plan-approval";

/** True when the page is running inside the mygo shell. */
export const insideShell = isMyGo();

// The browser preview is a development tool. A dynamic, DEV-guarded import
// keeps its fixture data out of packaged builds.
const MOCK = import.meta.env.DEV;
type MockModule = typeof import("./mock");
let mockModule: Promise<MockModule> | null = null;
async function loadMock(): Promise<MockModule> {
  if (!MOCK) throw new Error("mock mode is only available in development");
  mockModule ??= import("./mock");
  return mockModule;
}

export const api = {
  async bootstrap(): Promise<Bootstrap> {
    if (!insideShell && MOCK) return (await loadMock()).mockBootstrap();
    return Desktop.bootstrap();
  },
  async chooseProject(): Promise<Workspace | null> {
    if (!insideShell) return null;
    const ws = await Desktop.chooseProject();
    return ws.path ? ws : null;
  },
  async openProject(path: string): Promise<Workspace> {
    return Desktop.openProject(path);
  },
  async removeRecent(path: string): Promise<void> {
    if (!insideShell) return;
    await Desktop.removeRecent(path);
  },
  async workspaceTrust(workspace: string): Promise<Info> {
    if (!insideShell && MOCK) return (await loadMock()).mockWorkspaceTrust(workspace);
    if (!insideShell) {
      return {
        path: workspace,
        requiresTrust: false,
        resources: [],
        decision: "trusted",
        source: "none",
        effective: true,
        changed: false,
        gitAllowed: false,
      };
    }
    return Desktop.workspaceTrust(workspace);
  },
  async setTrust(workspace: string, decision: string): Promise<Info> {
    if (!insideShell && MOCK) return (await loadMock()).mockSetTrust(workspace, decision);
    if (!insideShell) {
      return {
        path: workspace,
        requiresTrust: true,
        resources: [".pi/extensions"],
        decision,
        source: "app",
        effective: decision === "trusted",
        changed: false,
        gitAllowed: false,
      };
    }
    return Desktop.setTrust(workspace, decision);
  },
  async setTheme(theme: string): Promise<void> {
    if (!insideShell) return;
    await Desktop.setTheme(theme);
  },
  async setPreferences(p: Preferences): Promise<void> {
    if (!insideShell) {
      if (MOCK) (await loadMock()).setMockPreferences(p);
      return;
    }
    await Desktop.setPreferences(p);
  },
  async listCompanions(cwd: string): Promise<CompanionList> {
    if (!insideShell && MOCK) return (await loadMock()).mockListCompanions(cwd);
    return Desktop.listCompanions(cwd);
  },
  async saveCompanion(req: SaveRequest): Promise<Companion> {
    if (!insideShell && MOCK) return (await loadMock()).mockSaveCompanion(req);
    return Desktop.saveCompanion(req);
  },
  async adoptCompanion(cwd: string, scope: string, file: string): Promise<Companion> {
    if (!insideShell && MOCK) return (await loadMock()).mockAdoptCompanion(cwd, scope, file);
    return Desktop.adoptCompanion(cwd, scope, file);
  },
  async deleteCompanion(id: string, cwd: string): Promise<void> {
    if (!insideShell && MOCK) return (await loadMock()).mockDeleteCompanion(id);
    await Desktop.deleteCompanion(id, cwd);
  },
  async retryCompanionMigration(cwd: string): Promise<CompanionList> {
    if (!insideShell && MOCK) return (await loadMock()).mockRetryCompanionMigration(cwd);
    return Desktop.retryCompanionMigration(cwd);
  },
  async resetCompanionIndex(cwd: string): Promise<CompanionList> {
    if (!insideShell && MOCK) return (await loadMock()).mockResetCompanionIndex(cwd);
    return Desktop.resetCompanionIndex(cwd);
  },
  async notify(id: string, title: string, body: string): Promise<void> {
    if (!insideShell) return;
    await Desktop.notify(id, title, body);
  },
  async setPiPath(path: string): Promise<PiStatus> {
    if (!insideShell && MOCK) return (await loadMock()).mockBootstrap().pi;
    return Desktop.setPiPath(path);
  },
  async checkPi(): Promise<PiStatus> {
    if (!insideShell && MOCK) return (await loadMock()).mockBootstrap().pi;
    return Desktop.checkPi();
  },
  async checkUpdates(): Promise<void> {
    if (!insideShell) return;
    await Desktop.checkUpdates();
  },
  async diagnostics(): Promise<Diagnostics | null> {
    if (!insideShell && MOCK) return (await loadMock()).mockDiagnostics();
    if (!insideShell) return null;
    return Desktop.diagnostics();
  },
  /** Saved "Always allow" grants (ADR-043). */
  async approvalGrants(): Promise<ApprovalGrants> {
    if (!insideShell && MOCK) return (await loadMock()).mockApprovalGrants();
    if (!insideShell) return { grants: [] };
    return Desktop.approvalGrants();
  },
  async revokeApprovalGrant(grant: Pick<Grant, "workspace" | "tool" | "command">): Promise<void> {
    if (!insideShell && MOCK) {
      return (await loadMock()).mockRevokeApprovalGrant(grant.workspace, grant.tool, grant.command);
    }
    if (!insideShell) return;
    await Desktop.revokeApprovalGrant(grant.workspace, grant.tool, grant.command);
  },
  async clearApprovalGrants(): Promise<void> {
    if (!insideShell && MOCK) return (await loadMock()).mockClearApprovalGrants();
    if (!insideShell) return;
    await Desktop.clearApprovalGrants();
  },
  async runtimeDiagnostics(): Promise<string[]> {
    if (!insideShell && MOCK) return (await loadMock()).mockRuntimeDiagnostics();
    return Desktop.runtimeDiagnostics();
  },
  async openExternal(url: string): Promise<void> {
    if (!insideShell) return;
    await Desktop.openExternal(url);
  },
  async reveal(path: string): Promise<void> {
    if (!insideShell) return;
    await Desktop.reveal(path);
  },
  onMenuCommand(listener: (payload: MenuCommand) => void): () => void {
    if (!insideShell) return () => {};
    return events.menuCommand.on(listener);
  },
  onPiStatus(listener: (status: PiStatus) => void): () => void {
    if (!insideShell) return () => {};
    return events.piStatusChanged.on((p) => listener(p.status));
  },
  async listSessions(workspace: string, limit = 50): Promise<Summary[]> {
    if (!insideShell && MOCK) return (await loadMock()).mockListSessions(workspace, limit);
    return Sessions.list(workspace, limit);
  },
  /**
   * Searches session text for the command palette. Aborting the signal
   * cancels the Go scan and rejects the promise.
   */
  async searchSessions(
    workspace: string,
    query: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<SearchHit[]> {
    if (!insideShell && MOCK)
      return (await loadMock()).mockSearchSessions(workspace, query, limit, signal);
    return Sessions.search.with({ signal })(workspace, query, limit);
  },
  /**
   * Reads the newest page of a session's history. Aborting the signal
   * cancels the Go read and rejects the promise.
   */
  async readSession(path: string, signal: AbortSignal): Promise<Transcript> {
    if (!insideShell && MOCK) return (await loadMock()).mockRead(path, signal);
    return Sessions.read.with({ signal })(path);
  },
  /**
   * Reads the page of history before `cursor`. It rejects with "session
   * history changed" when the file no longer matches the cursor.
   */
  async readSessionEarlier(path: string, cursor: Cursor, signal: AbortSignal): Promise<Page> {
    if (!insideShell && MOCK) return (await loadMock()).mockReadEarlier(path, cursor, signal);
    return Sessions.readEarlier.with({ signal })(path, cursor);
  },
  async summarySession(path: string): Promise<Summary> {
    if (!insideShell && MOCK) return (await loadMock()).mockSummary(path);
    return Sessions.summary(path);
  },
  /** Reads the newest page ending at `leafId`; aborting cancels the Go read. */
  async readSessionAt(path: string, leafId: string, signal: AbortSignal): Promise<Transcript> {
    if (!insideShell && MOCK) return (await loadMock()).mockRead(path, signal, leafId);
    return Sessions.readAt.with({ signal })(path, leafId);
  },
  async getTree(id: string): Promise<unknown> {
    if (!insideShell && MOCK) return (await loadMock()).mockTree(id);
    return Agent.getTree(id);
  },
  async getEntries(id: string): Promise<unknown> {
    if (!insideShell && MOCK) return (await loadMock()).mockEntries(id);
    if (!insideShell) return { leafId: "a3", entries: [] };
    return Agent.getEntries(id);
  },
  async forkSession(id: string, entryId: string): Promise<SessionInfo> {
    if (!insideShell && MOCK) return (await loadMock()).mockReplaceSession(id);
    return Agent.fork(id, entryId);
  },
  async cloneSession(id: string): Promise<SessionInfo> {
    if (!insideShell && MOCK) return (await loadMock()).mockReplaceSession(id);
    return Agent.clone(id);
  },
  async navigateTree(id: string, entryId: string, summarize: boolean): Promise<void> {
    if (!insideShell && MOCK) return (await loadMock()).mockNavigateTree(id, entryId);
    if (!insideShell) return;
    await Agent.navigateTree(id, entryId, summarize);
  },
  /** Deletes a message from the model context through the bridge (ADR-037). */
  async deleteMessages(id: string, entryId: string): Promise<void> {
    if (!insideShell && MOCK) return (await loadMock()).mockDeleteMessages(id, entryId);
    if (!insideShell) return;
    await Agent.deleteMessages(id, entryId);
  },
  /** Undoes the deletions holding `entryIds` while pi has not applied them. */
  async restoreMessages(id: string, entryIds: string[]): Promise<void> {
    if (!insideShell && MOCK) return (await loadMock()).mockRestoreMessages(id, entryIds);
    if (!insideShell) return;
    await Agent.restoreMessages(id, entryIds);
  },
  /**
   * Slims the context through the bridge (ADR-040), keeping the most recent
   * `keep` turns. In the browser preview, the mock records it and sends a new
   * preview status.
   */
  async slimContext(id: string, keep: number): Promise<void> {
    if (!insideShell && MOCK) {
      const status = (await loadMock()).mockSlimContext(id, keep);
      mockEmit({
        sessionId: id,
        kind: "extension-ui",
        raw: {
          type: "extension_ui_request",
          id: `mock-slim-${Date.now()}`,
          method: "setStatus",
          statusKey: SLIM_STATUS,
          statusText: status,
        },
      });
      return;
    }
    if (!insideShell) return;
    await Agent.slimContext(id, keep);
  },
  async setName(id: string, name: string): Promise<void> {
    if (!insideShell) {
      if (MOCK) (await loadMock()).mockNamed(id, name);
      return;
    }
    await Agent.setName(id, name);
  },
  async exportSession(path: string): Promise<string> {
    if (!insideShell) return "/tmp/mock-session.html";
    return Sessions.exportHtml(path);
  },
  async deleteSession(path: string): Promise<void> {
    if (!insideShell) {
      if (MOCK) (await loadMock()).mockDeleteSession(path);
      return;
    }
    await Sessions.delete(path);
  },
  async revealSession(path: string): Promise<void> {
    if (!insideShell) return;
    await Sessions.reveal(path);
  },
  async startSession(req: StartRequest): Promise<SessionInfo> {
    if (!insideShell && MOCK) {
      const mock = await loadMock();
      const info = mock.mockStart(req);
      mock.mockTrackTitle(info.id, !req.path);
      mockEmit({
        sessionId: info.id,
        kind: "extension-ui",
        raw: {
          type: "extension_ui_request",
          id: "guard-status",
          method: "setStatus",
          statusKey: "brandy-agent:guard",
          statusText: mock.mockPermissionMode(info.id, req.permissionMode),
        },
      });
      mockEmit({
        sessionId: info.id,
        kind: "extension-ui",
        raw: {
          type: "extension_ui_request",
          id: "slim-status",
          method: "setStatus",
          statusKey: SLIM_STATUS,
          statusText: mock.mockSlimStatus(info.id),
        },
      });
      if (req.companionId) {
        mockEmit({
          sessionId: info.id,
          kind: "extension-ui",
          raw: {
            type: "extension_ui_request",
            id: "companion-status",
            method: "setStatus",
            statusKey: "brandy-agent:companion",
            statusText: req.companionId,
          },
        });
      }
      return info;
    }
    return Agent.start(req);
  },
  async closeSession(id: string): Promise<void> {
    if (!insideShell) {
      if (MOCK) (await loadMock()).mockCloseSession(id);
      return;
    }
    await Agent.close(id);
  },
  async previewApproval(sessionId: string): Promise<void> {
    if (insideShell) return;
    // The structured request the bridge sends in Auto mode after the AI
    // check left the call to the user.
    const request = {
      tool: "bash",
      command: "rm -rf /tmp/brandy-agent-old-cache",
      risks: ["destructive:recursive_removal", "outside_command"],
      floor: [],
      judge: {
        status: "ask",
        risk: "medium",
        reason: "Deletes a cache folder outside the project; the user did not ask for it.",
      },
    };
    mockEmit({
      sessionId,
      kind: "extension-ui",
      raw: {
        type: "extension_ui_request",
        id: `mock-approval-${Date.now()}`,
        method: "select",
        title: `brandy-agent:approval\n${JSON.stringify(request)}`,
        options: ["Allow once", "Allow for this session", "Deny"],
      },
    });
  },
  async prompt(req: PromptRequest): Promise<{ disposition: string }> {
    if (!insideShell) {
      if (!MOCK) throw new Error("mock mode is only available in development");
      const mode = /^\/brandy-agent-permissions (\S*)$/.exec(req.message);
      if (mode) {
        mockEmit({
          sessionId: req.sessionId,
          kind: "extension-ui",
          raw: {
            type: "extension_ui_request",
            id: `mock-permissions-${Date.now()}`,
            method: "setStatus",
            statusKey: "brandy-agent:guard",
            statusText: (await loadMock()).mockSetPermissionMode(req.sessionId, mode[1]!),
          },
        });
        return { disposition: "handled" };
      }
      return mockPrompt(req, mockEmit);
    }
    return Agent.prompt(req);
  },
  async abortSession(id: string): Promise<void> {
    if (!insideShell) {
      if (!MOCK) return;
      clearInterval(mockStream);
      mockStream = undefined;
      mockEndRetry(id, false);
      // Like pi, an abort continues with messages still queued.
      const queued = mockTakeQueue(id);
      if (queued.steering.length + queued.followUp.length > 0) {
        mockEmit({ sessionId: id, kind: "event", raw: { type: "queue_update", ...queued } });
        mockRun(id, [...queued.steering, ...queued.followUp], mockEmit);
        return;
      }
      mockEmit({ sessionId: id, kind: "event", raw: { type: "agent_settled", aborted: true } });
      return;
    }
    await Agent.abort(id);
  },
  async clearQueue(id: string): Promise<QueuedMessages> {
    if (!insideShell) {
      if (!MOCK) return { steering: [], followUp: [] };
      const queued = mockTakeQueue(id);
      mockEmit({
        sessionId: id,
        kind: "event",
        raw: { type: "queue_update", steering: [], followUp: [] },
      });
      return queued;
    }
    return Agent.clearQueue(id);
  },
  async abortRetry(id: string): Promise<void> {
    if (!insideShell) {
      if (MOCK && mockEndRetry(id, false)) {
        mockEmit({ sessionId: id, kind: "event", raw: { type: "agent_settled", aborted: false } });
      }
      return;
    }
    await Agent.abortRetry(id);
  },
  /**
   * Browser preview only: a reply that overflows the context window. As in
   * pi, the failed reply leaves the model context, pi compacts and retries
   * once, and the retry overflows again.
   */
  async previewOverflow(sessionId: string): Promise<void> {
    if (insideShell || !MOCK) return;
    const mock = await loadMock();
    const stamp = Date.now();
    // A reply rejected before it streams has no content and no row; the
    // thinking block gives the preview a row to fold.
    const failed = (timestamp: number) => ({
      role: "assistant",
      content: [{ type: "thinking", thinking: "Reading the full build log first." }],
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      stopReason: "error",
      errorMessage: "prompt is too long: 213462 tokens > 200000 maximum",
      timestamp,
    });
    const entry = (id: string, message: unknown, timestamp: number): Entry => ({
      id,
      type: "message",
      role: "assistant",
      message,
      timestamp: new Date(timestamp).toISOString(),
    });
    const edit: Entry = {
      id: `ov-${stamp}-edit`,
      type: "context_edit",
      targetId: `ov-${stamp}`,
      replacement: null,
    };
    mockEmit({ sessionId, kind: "event", raw: { type: "agent_start" } });
    mockEmit({ sessionId, kind: "event", raw: { type: "message_end", message: failed(stamp) } });
    mock.mockAppendEntries(sessionId, [entry(`ov-${stamp}`, failed(stamp), stamp), edit]);
    mockEmit({ sessionId, kind: "event", raw: { type: "entry_appended", entry: edit } });
    mockEmit({ sessionId, kind: "event", raw: { type: "compaction_start", reason: "overflow" } });
    setTimeout(() => {
      const result = { summary: "Earlier work on the cache.", tokensBefore: 196_000 };
      mock.mockAppendEntries(sessionId, [
        { id: `ov-${stamp}-compaction`, type: "compaction", ...result },
      ]);
      mockUsageUnknown.add(sessionId);
      mockEmit({
        sessionId,
        kind: "event",
        raw: { type: "compaction_end", reason: "overflow", result, willRetry: true },
      });
      const retried = stamp + 2;
      mockEmit({ sessionId, kind: "event", raw: { type: "agent_start" } });
      mockEmit({
        sessionId,
        kind: "event",
        raw: { type: "message_end", message: failed(retried) },
      });
      mock.mockAppendEntries(sessionId, [entry(`ov-${retried}`, failed(retried), retried)]);
      mockEmit({
        sessionId,
        kind: "event",
        raw: {
          type: "compaction_end",
          reason: "overflow",
          aborted: false,
          willRetry: false,
          errorMessage:
            "Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.",
        },
      });
      mockEmit({ sessionId, kind: "event", raw: { type: "agent_settled", aborted: false } });
    }, 2500);
  },
  /** Browser preview only: a model error that pi retries after a delay. */
  previewRetry(sessionId: string): void {
    if (insideShell || !MOCK) return;
    if (mockStream) clearInterval(mockStream);
    mockStream = undefined;
    mockEndRetry(sessionId, false);
    const delayMs = 30_000;
    mockEmit({ sessionId, kind: "event", raw: { type: "agent_start" } });
    mockEmit({
      sessionId,
      kind: "event",
      raw: {
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs,
        errorMessage: "529 overloaded_error: Overloaded",
      },
    });
    mockRetry.set(
      sessionId,
      setTimeout(() => {
        mockEndRetry(sessionId, true);
        mockRun(sessionId, [], mockEmit);
      }, delayMs),
    );
  },
  async respondUI(sessionId: string, resp: UIResponse): Promise<void> {
    if (!insideShell) return;
    await Agent.respondUI(sessionId, resp);
  },
  /** Compacts the context; a focus that is not blank directs pi's summary. */
  async compactSession(id: string, focus = ""): Promise<unknown> {
    if (!insideShell && MOCK) return mockCompact(id);
    if (!insideShell) return null;
    return Agent.compact(id, focus);
  },
  async getModels(id: string): Promise<Model[]> {
    if (!insideShell && MOCK) return (await loadMock()).mockModels();
    return Agent.getModels(id);
  },
  async refreshModels(id: string): Promise<Model[]> {
    if (!insideShell && MOCK) return (await loadMock()).mockModels();
    return Agent.refreshModels(id);
  },
  async getThinkingLevels(id: string): Promise<string[]> {
    if (!insideShell) return ["off", "low", "medium", "high"];
    return Agent.getThinkingLevels(id);
  },
  async setModel(id: string, provider: string, model: string): Promise<Model> {
    if (!insideShell && MOCK) {
      const models = (await loadMock()).mockModels();
      const selected = models.find((m) => m.provider === provider && m.id === model);
      if (!selected) throw new Error(t("The selected model was not confirmed"));
      return selected;
    }
    return Agent.setModel(id, provider, model);
  },
  /**
   * Makes "off" turn thinking off for a models.json model before the session
   * switches to it; it may write the model's entry (ADR-032).
   */
  async prepareThinkingOff(provider: string, model: string): Promise<ThinkingOffResult> {
    if (!insideShell)
      return MOCK ? (await loadMock()).mockPrepareThinkingOff() : { status: "ready" };
    return PiConfig.prepareThinkingOff(provider, model);
  },
  async setThinking(id: string, level: string): Promise<void> {
    if (!insideShell) return;
    await Agent.setThinking(id, level);
  },
  async setAutoCompaction(id: string, enabled: boolean): Promise<void> {
    if (!insideShell) return;
    await Agent.setAutoCompaction(id, enabled);
  },
  async mcpList(workspace: string): Promise<Listing> {
    if (!insideShell && MOCK) return (await loadMock()).mockMcpList(workspace);
    return MCP.list(workspace);
  },
  async mcpSetEnabled(
    workspace: string,
    name: string,
    enabled: boolean,
    local: boolean,
  ): Promise<void> {
    if (!insideShell && MOCK) return (await loadMock()).mockMcpSetEnabled(name, enabled, local);
    await MCP.setEnabled(workspace, name, enabled, local);
  },
  async mcpRemove(workspace: string, name: string, local: boolean): Promise<void> {
    if (!insideShell && MOCK) return (await loadMock()).mockMcpRemove(name, local);
    await MCP.remove(workspace, name, local);
  },
  async mcpAdd(workspace: string, req: AddRequest): Promise<void> {
    if (!insideShell && MOCK) return (await loadMock()).mockMcpAdd(req);
    await MCP.add(workspace, req);
  },
  async piConfigInspect(workspace: string): Promise<PiConfigSnapshot> {
    if (!insideShell && MOCK) return (await loadMock()).mockPiConfig(workspace);
    return PiConfig.inspect(workspace);
  },
  async piConfigModels(): Promise<AvailableModel[]> {
    if (!insideShell && MOCK) return (await loadMock()).mockPiModels();
    return PiConfig.models();
  },
  /**
   * Lists the models of a provider draft. Aborting the signal cancels the Go
   * call and rejects the promise.
   */
  async piConfigListModels(req: ListModelsRequest, signal: AbortSignal): Promise<ListModelsResult> {
    if (!insideShell && MOCK) return (await loadMock()).mockPiListModels(req, signal);
    return PiConfig.listModels.with({ signal })(req);
  },
  /**
   * Speaks a text. Audio parts go to `onChunk` in order, all of them before
   * the promise settles. Aborting the signal cancels the Go request, and the
   * promise then rejects.
   */
  async speak(
    req: SpeechRequest,
    onChunk: (chunk: SpeechChunk) => void,
    signal: AbortSignal,
  ): Promise<SpeechResult> {
    if (!insideShell && MOCK) return (await loadMock()).mockSpeak(req, onChunk, signal);
    if (!insideShell) return { problem: "network" };
    return PiConfig.speak.with({ signal })(req, new Channel<SpeechChunk>(onChunk));
  },
  /**
   * Opens a voice session for one reply, where the service has them. An
   * empty id means there is none. It cannot be canceled: a session opened
   * for a reply that was stopped meanwhile has an id to close it by.
   */
  async speechSessionOpen(req: SpeechRequest): Promise<SpeechSessionResult> {
    if (!insideShell && MOCK) return (await loadMock()).mockSpeechSessionOpen(req);
    if (!insideShell) return { id: "", supported: false };
    return PiConfig.speechSessionOpen(req);
  },
  /** Ends a voice session on the service. Best effort: a failure is not reported. */
  async speechSessionClose(req: SpeechRequest): Promise<void> {
    if (!insideShell) return;
    await PiConfig.speechSessionClose(req);
  },
  /** Lists the voices a speech service reports. Aborting the signal cancels the Go request. */
  async speechVoices(req: SpeechRequest, signal: AbortSignal): Promise<SpeechVoicesResult> {
    if (!insideShell && MOCK) return (await loadMock()).mockSpeechVoices(req);
    if (!insideShell) return { voices: [], problem: "network" };
    return PiConfig.speechVoices.with({ signal })(req);
  },
  async piConfigSetDefaultModel(provider: string, model: string): Promise<void> {
    if (!insideShell) return;
    await PiConfig.setDefaultModel(provider, model);
  },
  async piConfigSetDefaults(provider: string, model: string, thinking: string): Promise<void> {
    if (!insideShell) return;
    await PiConfig.setDefaults(provider, model, thinking);
  },
  /**
   * Stores the compaction threshold and writes it to pi's settings for each
   * listed model (ADR-046); -1 writes the stored one again.
   */
  async piConfigSetCompactAt(percent: number): Promise<CompactAtResult> {
    if (!insideShell && MOCK) return (await loadMock()).mockSetCompactAt(percent);
    if (!insideShell) return { applied: 0, kept: [] };
    return PiConfig.setCompactAt(percent);
  },
  async piConfigSaveProvider(input: ProviderInput): Promise<void> {
    if (!insideShell) return;
    await PiConfig.saveProvider(input);
  },
  async piConfigRemoveProvider(id: string): Promise<void> {
    if (!insideShell) return;
    await PiConfig.removeProvider(id);
  },
  async piConfigAddPath(kind: string, path: string): Promise<void> {
    if (!insideShell) return;
    await PiConfig.addPath(kind, path);
  },
  async piConfigRemovePath(kind: string, path: string): Promise<void> {
    if (!insideShell) return;
    await PiConfig.removePath(kind, path);
  },
  async piConfigAddPackage(source: string): Promise<void> {
    if (!insideShell) return;
    await PiConfig.addPackage(source);
  },
  async piConfigRemovePackage(source: string): Promise<void> {
    if (!insideShell) return;
    await PiConfig.removePackage(source);
  },
  async gitStatus(workspace: string): Promise<Status> {
    if (!insideShell && MOCK) return (await loadMock()).mockGitStatus();
    return Git.status(workspace);
  },
  async gitDiff(workspace: string, path: string): Promise<string> {
    if (!insideShell && MOCK) return (await loadMock()).mockDiff(path);
    return Git.diff(workspace, path);
  },
  async revertFile(workspace: string, path: string): Promise<void> {
    if (!insideShell) return;
    await Git.revert(workspace, path);
  },
  async gitHunks(workspace: string, path: string): Promise<FileHunks> {
    if (!insideShell && MOCK) return (await loadMock()).mockHunks(path);
    if (!insideShell) return { path, unstaged: { hunks: [] }, staged: { hunks: [] } };
    return Git.hunks(workspace, path);
  },
  async gitStageHunks(workspace: string, path: string, ids: string[]): Promise<void> {
    if (!insideShell && MOCK) return (await loadMock()).mockStageHunks(path, ids);
    if (!insideShell) return;
    await Git.stageHunks(workspace, path, ids);
  },
  async gitUnstageHunks(workspace: string, path: string, ids: string[]): Promise<void> {
    if (!insideShell && MOCK) return (await loadMock()).mockUnstageHunks(path, ids);
    if (!insideShell) return;
    await Git.unstageHunks(workspace, path, ids);
  },
  async gitDiscardHunks(workspace: string, path: string, ids: string[]): Promise<void> {
    if (!insideShell && MOCK) return (await loadMock()).mockDiscardHunks(path, ids);
    if (!insideShell) return;
    await Git.discardHunks(workspace, path, ids);
  },
  async gitStageFile(workspace: string, path: string): Promise<void> {
    if (!insideShell && MOCK) return (await loadMock()).mockStageFile(path);
    if (!insideShell) return;
    await Git.stageFile(workspace, path);
  },
  async gitUnstageFile(workspace: string, path: string): Promise<void> {
    if (!insideShell && MOCK) return (await loadMock()).mockUnstageFile(path);
    if (!insideShell) return;
    await Git.unstageFile(workspace, path);
  },
  /**
   * Starts a read-only review of the session project's changes (ADR-044):
   * Go reads the diff and the bridge runs the review. The browser preview
   * plays a canned review.
   */
  async startReview(req: ReviewRequest): Promise<ReviewStarted> {
    if (!insideShell && MOCK) return mockReview(req);
    if (!insideShell) throw new Error("reviews need the desktop app");
    return Agent.startReview(req);
  },
  /** Ends a review that is not running, recording it as cancelled. */
  async cancelReview(id: string): Promise<void> {
    if (!insideShell) {
      if (MOCK) mockStatus(id, REVIEW_STATUS, undefined);
      return;
    }
    await Agent.cancelReview(id);
  },
  async gitCommit(workspace: string, message: string): Promise<CommitResult> {
    if (!insideShell && MOCK) return (await loadMock()).mockCommit(message);
    if (!insideShell) return { hash: "", subject: message };
    return Git.commit(workspace, message);
  },
  async worktrees(workspace: string): Promise<Worktree[]> {
    if (!insideShell) {
      return [
        { path: "/Users/you/Projects/atlas", branch: "main", head: "9f3c2a1" },
        { path: "/Users/you/Projects/atlas-feature", branch: "feature/cache", head: "2b7d9e0" },
      ];
    }
    return Git.worktrees(workspace);
  },
  async addWorktree(
    workspace: string,
    path: string,
    branch: string,
    createBranch: boolean,
  ): Promise<AddWorktreeResult> {
    if (!insideShell) return { trustSaved: true };
    return Git.addWorktree(workspace, path, branch, createBranch);
  },
  async removeWorktree(workspace: string, path: string, force: boolean): Promise<void> {
    if (!insideShell) return;
    await Git.removeWorktree(workspace, path, force);
  },
  async listFiles(workspace: string, limit = 300): Promise<Hit[]> {
    if (!insideShell) {
      return browserFiles()
        .slice(0, limit)
        .map((path) => ({ path, name: pathName(path) }));
    }
    return Files.list(workspace, limit);
  },
  async readFile(workspace: string, path: string): Promise<FileView> {
    if (!insideShell) {
      return {
        path,
        text: `// ${path}\n\nexport const demo = true;\n`,
        size: 42,
        truncated: false,
        binary: false,
      };
    }
    return Files.read(workspace, path, 512 * 1024);
  },
  async searchFiles(workspace: string, query: string, limit = 12): Promise<Hit[]> {
    if (!insideShell) {
      return browserFiles()
        .filter((f) => !query || f.toLowerCase().includes(query.toLowerCase()))
        .slice(0, limit)
        .map((path) => ({ path, name: pathName(path) }));
    }
    return Files.search(workspace, query, limit);
  },
  async getStats(id: string): Promise<unknown> {
    if (!insideShell) {
      // pi reports no size after a compaction until the next reply.
      if (mockUsageUnknown.has(id)) {
        return { contextUsage: { tokens: null, contextWindow: 200000, percent: null } };
      }
      return { contextUsage: { tokens: 128000, contextWindow: 200000, percent: 64 } };
    }
    return Agent.getStats(id);
  },
  async getCommands(id: string): Promise<unknown> {
    if (!insideShell) {
      return {
        commands: [
          { name: "review", description: "Review the current changes", source: "prompt" },
          {
            name: "skill:frontend-design",
            description: "Apply the frontend design skill",
            source: "skill",
          },
          { name: "subagents", description: "Administer subagents", source: "extension" },
        ],
      };
    }
    return Agent.getCommands(id);
  },
  async startAuth(provider: string, apiKey: boolean): Promise<{ id: string; provider: string }> {
    if (!insideShell) {
      const id = `mock-login-${Date.now()}`;
      // pi can print before Start returns its id; the mock does the same so the
      // preview exercises the dialog's early-event buffer.
      for (const listener of mockAuthOutput)
        listener({
          id,
          data: "Provider login (mock)\r\nPaste your key or complete the browser flow.\r\n> ",
        });
      return { id, provider };
    }
    return Auth.start(provider, apiKey);
  },
  async authWrite(id: string, data: string): Promise<void> {
    if (!insideShell) {
      for (const listener of mockAuthOutput)
        listener({ id, data: data === "\r" ? "\r\nDone.\r\n" : data });
      if (data === "\r") {
        for (const listener of mockAuthExit) listener({ id, code: 0 });
      }
      return;
    }
    await Auth.write(id, data);
  },
  async authResize(id: string, cols: number, rows: number): Promise<void> {
    if (!insideShell) return;
    await Auth.resize(id, cols, rows);
  },
  async authCancel(id: string): Promise<void> {
    if (!insideShell) return;
    await Auth.cancel(id);
  },
  onAuthOutput(listener: (o: Output) => void): () => void {
    if (!insideShell) {
      if (!MOCK) return () => {};
      mockAuthOutput.add(listener);
      return () => mockAuthOutput.delete(listener);
    }
    return events.authOutput.on(listener);
  },
  onAuthExit(listener: (o: Exit) => void): () => void {
    if (!insideShell) {
      if (!MOCK) return () => {};
      mockAuthExit.add(listener);
      return () => mockAuthExit.delete(listener);
    }
    return events.authExit.on(listener);
  },
  onAgentEvent(listener: (ev: Event) => void): () => void {
    if (!insideShell) {
      if (!MOCK) return () => {};
      mockListeners.add(listener);
      return () => mockListeners.delete(listener);
    }
    return events.agentEvent.on(listener);
  },
};

const mockListeners = new Set<(ev: Event) => void>();
const mockAuthOutput = new Set<(o: Output) => void>();
const mockAuthExit = new Set<(o: Exit) => void>();
function mockEmit(ev: Event) {
  for (const listener of mockListeners) listener(ev);
}

// More files than the right panel lists, so the browser preview shows the
// truncated list and search beyond it.
function browserFiles(): string[] {
  return [
    "src/cache/watch.ts",
    "src/cache/index.ts",
    "src/api/client.ts",
    "tests/cache.test.ts",
    "README.md",
    ...Array.from({ length: 320 }, (_, i) => `fixtures/file-${String(i).padStart(3, "0")}.txt`),
  ];
}

let mockStream: ReturnType<typeof setInterval> | undefined;
let mockStreamSession: string | undefined;
const mockQueues = new Map<string, QueuedMessages>();
const mockRetry = new Map<string, ReturnType<typeof setTimeout>>();

// Mock sessions compacted since their last reply.
const mockUsageUnknown = new Set<string>();

// A manual compaction in the browser preview: pi's events, then its answer.
async function mockCompact(sessionId: string): Promise<unknown> {
  const mock = await loadMock();
  mockEmit({ sessionId, kind: "event", raw: { type: "compaction_start", reason: "manual" } });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const result = { summary: "Earlier work on the cache.", tokensBefore: 64_000 };
  mock.mockAppendEntries(sessionId, [
    { id: `mock-compaction-${Date.now()}`, type: "compaction", ...result },
  ]);
  mockUsageUnknown.add(sessionId);
  mockEmit({
    sessionId,
    kind: "event",
    raw: { type: "compaction_end", reason: "manual", result, willRetry: false },
  });
  return result;
}

function mockTakeQueue(sessionId: string): QueuedMessages {
  const queued = mockQueues.get(sessionId) ?? { steering: [], followUp: [] };
  mockQueues.delete(sessionId);
  return queued;
}

// Ends a pending mock retry the way pi does; returns whether one was pending.
function mockEndRetry(sessionId: string, success: boolean): boolean {
  const timer = mockRetry.get(sessionId);
  if (timer === undefined) return false;
  clearTimeout(timer);
  mockRetry.delete(sessionId);
  mockEmit({
    sessionId,
    kind: "event",
    raw: success
      ? { type: "auto_retry_end", success: true, attempt: 1 }
      : { type: "auto_retry_end", success: false, attempt: 1, finalError: "Retry cancelled" },
  });
  return true;
}

// Mock plan mode: the sessions in plan mode and the plan reply each offers.
const mockPlanning = new Set<string>();
const mockPlanReply = new Map<string, string>();

function mockStatus(sessionId: string, statusKey: string, statusText: string | undefined) {
  mockEmit({
    sessionId,
    kind: "extension-ui",
    raw: {
      type: "extension_ui_request",
      id: `mock-status-${statusKey}-${Date.now()}`,
      method: "setStatus",
      statusKey,
      statusText,
    },
  });
}

// Like the bridge's plan command: on, off, and approve <entryId> [review JSON].
function mockPlan(req: PromptRequest, emit: (ev: Event) => void, args: string) {
  const [, verb = "", id = "", rest = ""] = /^\s*(\S*)\s*(\S*)\s*([\s\S]*)$/.exec(args) ?? [];
  const sessionId = req.sessionId;
  const offered = mockPlanReply.get(sessionId);
  mockPlanReply.delete(sessionId);
  mockStatus(sessionId, PLAN_CANDIDATE_STATUS, undefined);
  if (verb === "on" || verb === "off") {
    if (verb === "on") mockPlanning.add(sessionId);
    else mockPlanning.delete(sessionId);
    mockStatus(sessionId, PLAN_STATUS, verb === "on" ? "plan" : undefined);
    return;
  }
  if (verb !== "approve" || !mockPlanning.has(sessionId)) return;
  if (!id || id !== offered) {
    if (offered) mockPlanReply.set(sessionId, offered);
    mockStatus(sessionId, PLAN_CANDIDATE_STATUS, offered);
    emit({
      sessionId,
      kind: "extension-ui",
      raw: {
        type: "extension_ui_request",
        id: `mock-notify-${Date.now()}`,
        method: "notify",
        message: "The plan changed. Review the latest plan.",
        notifyType: "warning",
      },
    });
    return;
  }
  mockPlanning.delete(sessionId);
  mockStatus(sessionId, PLAN_STATUS, undefined);
  const message = {
    role: "custom",
    customType: PLAN_EXECUTE_ENTRY,
    content: "The user approved the plan above. Plan mode is off. Carry out the plan now.",
    display: true,
    details: { planEntryId: id, ...(rest.trim() ? (JSON.parse(rest) as object) : {}) },
    timestamp: Date.now(),
  };
  emit({ sessionId, kind: "event", raw: { type: "agent_start" } });
  emit({ sessionId, kind: "event", raw: { type: "message_end", message } });
  mockRun(sessionId, [], emit);
}

// Like Go and the bridge: a review request row, then a verdict after a moment.
async function mockReview(req: ReviewRequest): Promise<ReviewStarted> {
  const sessionId = req.sessionId;
  if (mockStream !== undefined && mockStreamSession === sessionId) {
    throw new Error("wait for the current run to finish before starting a review");
  }
  if (req.target === "branch" && req.base?.startsWith("-")) {
    throw new Error("the base must not start with -");
  }
  const id = `${Date.now().toString(16)}`.padStart(32, "0");
  const files = [
    { path: "src/cache.ts", ranges: [{ start: 12, end: 30 }] },
    { path: "src/watcher.ts", ranges: [{ start: 40, end: 52 }] },
  ];
  mockStatus(sessionId, REVIEW_STATUS, id);
  mockEmit({ sessionId, kind: "event", raw: { type: "agent_start" } });
  mockEmit({
    sessionId,
    kind: "event",
    raw: {
      type: "message_end",
      message: {
        role: "custom",
        customType: REVIEW_ENTRY,
        content: "Review the uncommitted changes.",
        display: true,
        details: {
          id,
          target: req.target,
          ...(req.base ? { base: req.base } : {}),
          branch: "main",
          files,
          omitted: [],
          omittedCount: 0,
          skipped: [],
          skippedCount: 0,
          truncated: false,
        },
        timestamp: Date.now(),
      },
    },
  });
  setTimeout(() => {
    mockEmit({
      sessionId,
      kind: "event",
      raw: {
        type: "entry_appended",
        entry: {
          type: "custom",
          id: `mock-review-result-${id}`,
          customType: REVIEW_RESULT_ENTRY,
          data: {
            id,
            status: "done",
            verdict: "request_changes",
            summary:
              "Invalidates the cache on rename, but only for the new path; the old entry stays.",
            findings: [
              {
                path: "src/cache.ts",
                line: 18,
                severity: "error",
                title: "The old path is never removed",
                body: "Delete the entry under oldPath too, or the next read returns stale data.",
              },
              {
                path: "src/watcher.ts",
                line: 44,
                endLine: 47,
                severity: "info",
                title: "Debounce duplicates events",
                body: "Two renames within 50 ms collapse into one; that is fine here.",
              },
            ],
          },
        },
      },
    });
    mockStatus(sessionId, REVIEW_STATUS, undefined);
    mockEmit({ sessionId, kind: "event", raw: { type: "agent_settled", aborted: false } });
  }, 900);
  return { id, files: files.length, omittedCount: 0, skippedCount: 0, truncated: false };
}

function mockPrompt(req: PromptRequest, emit: (ev: Event) => void): { disposition: string } {
  const plan = /^\/brandy-agent-plan(?:\s+([\s\S]*))?$/.exec(req.message);
  if (plan) {
    mockPlan(req, emit, plan[1] ?? "");
    return { disposition: "handled" };
  }
  const busy =
    (mockStream !== undefined && mockStreamSession === req.sessionId) ||
    mockRetry.has(req.sessionId);
  if (busy && req.behavior) {
    // pi queues a message sent while it streams and runs it after this turn.
    const queued = mockQueues.get(req.sessionId) ?? { steering: [], followUp: [] };
    const next =
      req.behavior === "followUp"
        ? { ...queued, followUp: [...queued.followUp, req.message] }
        : { ...queued, steering: [...queued.steering, req.message] };
    mockQueues.set(req.sessionId, next);
    emit({ sessionId: req.sessionId, kind: "event", raw: { type: "queue_update", ...next } });
    return { disposition: "queued" };
  }
  // The bridge clears the offered plan when a run starts.
  if (mockPlanReply.delete(req.sessionId)) {
    mockStatus(req.sessionId, PLAN_CANDIDATE_STATUS, undefined);
  }
  emit({ sessionId: req.sessionId, kind: "event", raw: { type: "agent_start" } });
  mockRun(req.sessionId, [req.message], emit);
  return { disposition: "started" };
}

// Streams one canned reply after the given user messages. A queue left at
// the end runs as the next turn, before the run settles.
function mockRun(sessionId: string, messages: string[], emit: (ev: Event) => void) {
  if (mockStream) clearInterval(mockStream);
  mockStreamSession = sessionId;
  const stamp = Date.now();
  messages.forEach((message, index) =>
    emit({
      sessionId,
      kind: "event",
      raw: {
        type: "message_end",
        message: { role: "user", content: message, timestamp: stamp + index },
      },
    }),
  );
  const text =
    "Here is the shape of the change I would make.\n\n```go\nfunc invalidateRename(oldPath, newPath string) {\n    cache.Delete(oldPath)\n    cache.Delete(newPath)\n}\n```\n\n```mermaid\nflowchart LR\n  A[Watcher] --> B[Cache]\n  B --> C{Rename?}\n  C -->|yes| D[Invalidate old + new]\n  C -->|no| E[Keep entry]\n```\n\n| Path | Cache result |\n| --- | --- |\n| old | invalidated |\n| new | reloaded |\n\nThe old path alone was not enough: the next read reused the stale entry under the new path. The lookup is $O(1)$ either way.";
  let i = 0;
  mockStream = setInterval(() => {
    if (i === 0) {
      emit({
        sessionId,
        kind: "event",
        raw: {
          type: "message_start",
          message: {
            role: "assistant",
            content: [],
            model: "claude-sonnet-4-5",
            provider: "anthropic",
          },
        },
      });
    }
    const step = Math.max(2, Math.ceil(text.length / 90));
    const next = text.slice(i, i + step);
    i += step;
    if (next) emit({ sessionId, kind: "text", contentIndex: 0, delta: next });
    if (i >= text.length) {
      if (mockStream) clearInterval(mockStream);
      mockStream = undefined;
      mockUsageUnknown.delete(sessionId);
      emit({
        sessionId,
        kind: "event",
        raw: {
          type: "message_end",
          message: {
            role: "assistant",
            content: [{ type: "text", text }],
            model: "claude-sonnet-4-5",
            provider: "anthropic",
            stopReason: "stop",
            timestamp: stamp + messages.length,
            usage: {
              input: 100,
              output: 80,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 180,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
          },
        },
      });
      const queued = mockTakeQueue(sessionId);
      if (queued.steering.length + queued.followUp.length > 0) {
        emit({
          sessionId,
          kind: "event",
          raw: { type: "queue_update", steering: [], followUp: [] },
        });
        mockRun(sessionId, [...queued.steering, ...queued.followUp], emit);
        return;
      }
      emit({ sessionId, kind: "event", raw: { type: "agent_settled", aborted: false } });
      if (mockPlanning.has(sessionId)) {
        const id = `mock-plan-reply-${stamp}`;
        mockPlanReply.set(sessionId, id);
        mockStatus(sessionId, PLAN_CANDIDATE_STATUS, id);
      }
      // The bridge titles a new session after its first exchange.
      void loadMock().then((mock) => {
        const name = mock.mockTakeTitle(sessionId);
        if (name) emit({ sessionId, kind: "event", raw: { type: "session_info_changed", name } });
      });
    }
  }, 24);
}
