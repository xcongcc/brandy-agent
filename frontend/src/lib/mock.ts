import type {
  ApprovalGrants,
  AvailableModel,
  Companion,
  List as CompanionList,
  SaveRequest,
  Info as TrustInfo,
  ListedModel,
  ListModelsRequest,
  ListModelsResult,
  Snapshot as PiConfigSnapshot,
  SpeechChunk,
  SpeechRequest,
  SpeechResult,
  SpeechSessionResult,
  SpeechVoicesResult,
  ThinkingOffResult,
} from "../mygo";
import { localeOf, type Locale } from "./i18n";
import { mockRenameSession, mockSessionPath } from "./mock-chat";
import { mockMcpList } from "./mock-mcp";
import {
  UI_SIZE_MAX,
  UI_SIZE_MIN,
  type Bootstrap,
  type Diagnostics,
  type PiStatus,
  type Preferences,
  type PermissionPolicy,
  type Settings,
  permissionModeOf,
} from "./types";

export { mockMcpAdd, mockMcpList, mockMcpRemove, mockMcpSetEnabled } from "./mock-mcp";

const now = Date.now();
const pi: PiStatus = {
  found: true,
  path: "/Users/you/.bun/bin/pi",
  version: "1.6.0",
  compatible: true,
  source: "PATH",
  checking: false,
};

let settings: Settings = {
  version: 8,
  companionsMigrated: true,
  theme: "system",
  palette: "amber",
  lastWorkspace: "/Users/you/Projects/atlas",
  recents: [],
  trust: {},
  trustSnapshots: {},
  permissions: { policy: "smart", disabled: false, force: false },
  showWidgets: false,
  notifications: true,
  autoTitle: true,
  compactAt: 0,
  codeFontSize: 13,
  uiFontSize: 14,
  sendOnEnter: true,
  sidebarWidth: 280,
  rightWidth: 360,
  language: "system",
  speech: { enabled: false, speed: 1 },
};

/** What System resolves to in the preview: the browser's languages, as the shell reads the OS's. */
function mockSystemLanguage(): Locale {
  return localeOf(globalThis.navigator?.languages ?? []);
}

/** The language the preview shows: an explicit choice, else the browser's languages. */
export function mockLanguage(): Locale {
  return settings.language === "zh" || settings.language === "en"
    ? settings.language
    : mockSystemLanguage();
}

/** The browser preview stores the threshold; it applies to its three mock models. */
export function mockSetCompactAt(requested: number): { applied: number; kept: string[] } {
  // -1 writes the stored threshold again (COMPACT_AT_STORED).
  const percent = requested === -1 ? settings.compactAt : requested;
  settings.compactAt = percent;
  if (percent === 0) {
    delete settings.compactOverrides;
    return { applied: 0, kept: [] };
  }
  const reserve = 2000 * (100 - percent);
  settings.compactOverrides = {
    "mock/model-a": reserve,
    "mock/model-b": reserve,
    "mock/model-c": reserve,
  };
  return { applied: 3, kept: [] };
}

/** Applies a Preferences patch so the browser preview reflects its own UI. */
export function setMockPreferences(p: Preferences): void {
  if (p.language === "system" || p.language === "en" || p.language === "zh") {
    settings.language = p.language;
  }
  if (typeof p.showWidgets === "boolean") settings.showWidgets = p.showWidgets;
  if (typeof p.notifications === "boolean") settings.notifications = p.notifications;
  if (typeof p.autoTitle === "boolean") settings.autoTitle = p.autoTitle;
  if (p.palette) settings.palette = p.palette;
  if (typeof p.codeFontSize === "number") settings.codeFontSize = p.codeFontSize;
  if (typeof p.uiFontSize === "number") settings.uiFontSize = p.uiFontSize;
  if (typeof p.sendOnEnter === "boolean") settings.sendOnEnter = p.sendOnEnter;
  if (typeof p.sidebarWidth === "number") settings.sidebarWidth = p.sidebarWidth;
  if (typeof p.rightWidth === "number") settings.rightWidth = p.rightWidth;
  const policy = permissionModeOf(p.policy);
  if (policy) settings.permissions.policy = policy;
  if (typeof p.guardDisabled === "boolean") settings.permissions.disabled = p.guardDisabled;
  if (typeof p.guardForce === "boolean") settings.permissions.force = p.guardForce;
  if (p.speech) settings.speech = { ...p.speech };
}

const mockModes = new Map<string, PermissionPolicy>();

/** New mock sessions that still get a generated title, as the bridge decides at start. */
const mockTitleEligible = new Set<string>();

export function mockTrackTitle(id: string, isNew: boolean): void {
  if (isNew && settings.autoTitle) mockTitleEligible.add(id);
}

/** A rename always wins, so the session is never titled afterwards. */
export function mockNamed(id: string, name: string): void {
  mockRenameSession(id, name);
  mockTitleEligible.delete(id);
}

/** The canned title for the first settled run of an eligible session, once. */
export function mockTakeTitle(id: string): string | undefined {
  if (!mockTitleEligible.delete(id)) return undefined;
  return mockLanguage() === "zh" ? "修复重命名时的缓存" : "Fix cache on rename";
}

/**
 * The bridge's guard status for a mock session, as the real bridge reports
 * it: the session's saved mode, else the requested or default mode, and
 * nothing while built-in approvals are off.
 */
export function mockPermissionMode(id: string, requested?: string): PermissionPolicy | undefined {
  if (settings.permissions.disabled) return undefined;
  const key = mockSessionPath(id) ?? id;
  const mode =
    mockModes.get(key) ??
    permissionModeOf(requested) ??
    permissionModeOf(settings.permissions.policy) ??
    "smart";
  mockModes.set(key, mode);
  return mode;
}

/** Applies `/brandy-agent-permissions <mode>`; returns the mode to report. */
export function mockSetPermissionMode(id: string, value: string): PermissionPolicy | undefined {
  const mode = permissionModeOf(value);
  if (mode && !settings.permissions.disabled) mockModes.set(mockSessionPath(id) ?? id, mode);
  return mockPermissionMode(id);
}

// Companion files in the preview: two in the user's folder (one written by
// hand, without a UUID yet), one in the open project, and two files that
// cannot be loaded. `?companions=migration-failed` previews a failed
// migration and `?companions=index-damaged` a damaged companions.json.
const COMPANION_DIR = "/Users/you/.brandy-agent/agent/agents";
let mockCompanions: Companion[] = [
  {
    id: "5f2b1a9e-3c4d-4e8f-9a1b-2c3d4e5f6a7b",
    name: "Code reviewer",
    description: "Reviews diffs for regressions",
    prompt: "You review code changes. Point out regressions, missing tests, and risky edits.",
    avatar: "",
    scope: "user",
    hide: [],
    file: "code-reviewer.md",
    path: `${COMPANION_DIR}/code-reviewer.md`,
    revision: "r1",
    hasModel: true,
    hasTools: true,
  },
  {
    id: "",
    name: "Release notes",
    description: "",
    prompt: "Write short release notes from the merged pull requests.",
    avatar: "",
    scope: "user",
    hide: ["preamble", "rules"],
    file: "release-notes.md",
    path: `${COMPANION_DIR}/release-notes.md`,
    revision: "r1",
    hasModel: false,
    hasTools: false,
  },
];
let mockCompanionState = new URLSearchParams(globalThis.location?.search ?? "").get("companions");

function mockProjectCompanion(cwd: string): Companion {
  return {
    id: "8c7d6e5f-4a3b-4c2d-8e1f-0a9b8c7d6e5f",
    name: "Lint fixer",
    description: "Fixes lint errors in this repository",
    prompt: "Run the linter and fix what it reports.",
    avatar: "",
    scope: "project",
    hide: [],
    file: "lint-fixer.md",
    path: `${cwd}/.pi/agents/lint-fixer.md`,
    revision: "r1",
    hasModel: false,
    hasTools: true,
  };
}

export function mockListCompanions(cwd: string): CompanionList {
  const companions = [...mockCompanions, ...(cwd ? [mockProjectCompanion(cwd)] : [])];
  return {
    companions,
    known: companions
      .filter((c) => c.id)
      .map(({ id, name, avatar, hide }) => ({ id, name, avatar, hide })),
    issues: [
      {
        path: `${COMPANION_DIR}/translator.md`,
        scope: "user",
        code: "yaml",
        detail: "yaml: line 3: mapping values are not allowed in this context",
      },
      { path: `${COMPANION_DIR}/notes.md`, scope: "user", code: "missing-frontmatter" },
    ],
    userDir: COMPANION_DIR,
    projectDir: cwd ? `${cwd}/.pi/agents` : undefined,
    projectHidden: false,
    renamed: [],
    migrationError:
      mockCompanionState === "migration-failed"
        ? "migrate companions: create code-reviewer.md: no space left on device"
        : undefined,
    indexError:
      mockCompanionState === "index-damaged"
        ? "companions.json is damaged: invalid character 'x' looking for beginning of value"
        : undefined,
    indexResettable: mockCompanionState === "index-damaged",
  };
}

export function mockSaveCompanion(req: SaveRequest): Companion {
  const current = mockCompanions.find(
    (item) => (req.id && item.id === req.id) || (!req.id && req.file && item.file === req.file),
  );
  const companion: Companion = {
    ...(current ?? {
      scope: "user",
      file: `${req.name
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "-")}.md`,
      hasModel: false,
      hasTools: false,
    }),
    id: current?.id || crypto.randomUUID(),
    name: req.name.trim(),
    description: req.description.trim(),
    prompt: req.prompt.trim(),
    avatar: req.avatar,
    hide: req.hide,
    path: "",
    revision: crypto.randomUUID(),
  };
  companion.path = `${COMPANION_DIR}/${companion.file}`;
  mockCompanions = current
    ? mockCompanions.map((item) => (item === current ? companion : item))
    : [...mockCompanions, companion];
  return companion;
}

export function mockAdoptCompanion(cwd: string, _scope: string, file: string): Companion {
  const found = mockListCompanions(cwd).companions.find((item) => item.file === file);
  if (!found) throw new Error(`${file} was not found`);
  if (found.id) return found;
  const adopted = { ...found, id: crypto.randomUUID() };
  mockCompanions = mockCompanions.map((item) => (item.file === file ? adopted : item));
  return adopted;
}

export function mockDeleteCompanion(id: string): void {
  mockCompanions = mockCompanions.filter((item) => item.id !== id);
}

export function mockRetryCompanionMigration(cwd: string): CompanionList {
  mockCompanionState = null;
  return mockListCompanions(cwd);
}

export function mockResetCompanionIndex(cwd: string): CompanionList {
  mockCompanionState = null;
  mockCompanions = mockCompanions.map((item) => ({ ...item, id: "", avatar: "" }));
  return mockListCompanions(cwd);
}

function mockPiConfigFingerprint(servers: PiConfigSnapshot["userMcp"]): string {
  // Match the personal MCP fields tracked by pi configuration; return only a preview checksum.
  const content = JSON.stringify(
    servers.map(({ name, enabled, kind, url, command, args }) => [
      name,
      enabled,
      kind,
      url,
      command,
      args,
    ]),
  );
  let hash = 0x811c9dc5;
  for (let i = 0; i < content.length; i++) {
    hash = Math.imul(hash ^ content.charCodeAt(i), 0x01000193);
  }
  return `mock-pi-config-${(hash >>> 0).toString(16)}`;
}

/** A pi configuration for the browser-only UI dev server. */
export function mockPiConfig(workspace: string): PiConfigSnapshot {
  const { servers: mcp, projectTrusted: trusted } = mockMcpList(workspace);
  const { servers: userMcp } = mockMcpList("");
  return {
    agentDir: "/Users/you/.brandy-agent/agent",
    defaults: { provider: "magpie", model: "group/deepseek-flash", thinking: "high" },
    providers: [
      {
        id: "magpie",
        name: "Magpie",
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:3425/v1",
        apiKeySet: true,
        apiKeyEnv: false,
        entryHash: "mock-magpie",
        models: [
          {
            id: "group/deepseek-flash",
            prevId: "group/deepseek-flash",
            name: "DeepSeek Flash · routing group",
            contextWindow: 1000000,
            maxTokens: 393216,
            reasoning: true,
            input: ["text", "image"],
            thinkingLevelMap: { off: null, high: "reasoning_high", xhigh: "max" },
            samplingParams: { temperature: 0.6, top_p: 0.95 },
            samplingParamsByThinkingLevel: { high: { temperature: 1 } },
          },
          {
            id: "group/qwen-coder",
            prevId: "group/qwen-coder",
            name: "Qwen Coder",
            contextWindow: 262144,
            reasoning: false,
          },
        ],
      },
    ],
    skills: [
      {
        name: "ste",
        description: "Write reports in Simplified Technical English.",
        path: "/Users/you/.brandy-agent/agent/skills/ste",
        source: "user",
        active: true,
      },
      {
        name: "repo-docs",
        description: "Write and audit README and CONTRIBUTING files.",
        path: "/Users/you/.brandy-agent/agent/skills/repo-docs",
        source: "user",
        active: true,
        // Also declared in settings.json: the declaration stays removable.
        userRef: "~/.brandy-agent/agent/skills/repo-docs",
        stillDiscovered: true,
      },
      {
        name: "project-notes",
        description: "Project-specific release notes.",
        path: "/Users/you/Projects/atlas/.pi/skills/project-notes",
        source: "project",
        active: false,
      },
    ],
    extensions: [
      {
        name: "magpie",
        path: "/Users/you/.brandy-agent/agent/extensions/magpie.ts",
        source: "user",
        active: true,
      },
      {
        name: "local-tools",
        path: "/Users/you/Projects/atlas/.pi/extensions/local-tools.ts",
        source: "project",
        active: false,
      },
    ],
    packages: [
      { source: "npm:pi-subagents", project: false, active: true },
      { source: "npm:cc-safety-net", project: false, active: true },
    ],
    mcp,
    userMcp,
    trusted,
    fingerprint: mockPiConfigFingerprint(userMcp),
  };
}

// Declared parameters of a few mock models: valid, invalid, and partly declared.
const MOCK_DECLARED: Record<string, Omit<ListedModel, "id">> = {
  "gpt-5": { contextWindow: 400000, maxTokens: 128000, reasoning: true, input: ["text", "image"] },
  "gpt-4.1": { contextWindow: 1047576, maxTokens: 32768, input: ["text"] },
  "deepseek-reasoner": {
    contextWindow: 131072,
    reasoning: true,
    issues: [{ field: "maxTokens", source: "max_tokens", code: "not_positive", value: "0" }],
  },
  "qwen3-coder": {
    issues: [
      { field: "contextWindow", source: "context_length", code: "not_number" },
      { field: "reasoning", source: "capabilities", code: "bad_shape" },
    ],
  },
};

const MOCK_OPENAI_MODELS = [
  "gpt-5",
  "gpt-5-mini",
  "gpt-5-nano",
  "gpt-4.1",
  "gpt-4.1-mini",
  "o4-mini",
  "o3",
  "deepseek-chat",
  "deepseek-reasoner",
  "qwen3-coder",
  "qwen3-coder-flash",
  "qwen3-max",
  "qwen3-235b-a22b",
  "qwen3-32b",
  "kimi-k2",
  "kimi-k2-thinking",
  "glm-4.6",
  "glm-4.5-air",
  "minimax-m2",
  "llama-4-maverick",
  "llama-4-scout",
  "mistral-large",
  "mistral-medium",
  "codestral",
  "devstral-medium",
  "gemma-3-27b",
  "phi-4",
  "command-a",
  "grok-4",
  "grok-code-fast-1",
  "nova-pro",
  "ernie-4.5",
  "hunyuan-t1",
  "doubao-seed-1.6",
  "step-3",
  "yi-lightning",
  "baichuan-4",
  "sonar-pro",
  "jamba-large",
  "granite-4",
];

/**
 * Model-list fixtures for the preview, chosen from the draft so every state
 * can be reached: an Anthropic API lists Claude models with names; a base
 * URL containing "empty", "fail", or "slow" gives an empty list, a rejected
 * key, or a call that only ends when it is aborted. The supported API types
 * mirror `internal/piconf/listmodels.go`.
 */
export function mockPiListModels(
  req: ListModelsRequest,
  signal: AbortSignal,
): Promise<ListModelsResult> {
  const result = (r: Omit<ListModelsResult, "models"> & { models?: ListedModel[] }) =>
    Promise.resolve({ models: [], ...r });
  const api = req.api.trim();
  const base = req.baseUrl.trim();
  if (!["openai-completions", "openai-responses", "anthropic-messages"].includes(api)) {
    return result({ problem: "unsupported_api" });
  }
  if (!/^https?:\/\/[^/]/.test(base)) return result({ problem: "invalid_url" });
  if (base.includes("slow")) {
    return new Promise((_, reject) => {
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  }
  if (base.includes("empty")) return result({ problem: "empty" });
  if (base.includes("fail")) {
    return result({
      problem: "unauthorized",
      status: 401,
      detail: "Incorrect API key provided: •••",
    });
  }
  if (api === "anthropic-messages") {
    return result({
      models: [
        {
          id: "claude-haiku-4-5",
          name: "Claude Haiku 4.5",
          contextWindow: 200000,
          maxTokens: 64000,
          reasoning: true,
        },
        {
          id: "claude-opus-4-1",
          name: "Claude Opus 4.1",
          contextWindow: 200000,
          maxTokens: 32000,
          reasoning: true,
        },
        { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", contextWindow: 1000000 },
      ],
    });
  }
  return result({ models: MOCK_OPENAI_MODELS.map((id) => ({ id, ...MOCK_DECLARED[id] })) });
}

/** Checks a speech draft the way the Go side reports it; undefined when it would be sent. */
function mockSpeechProblem(req: SpeechRequest): SpeechResult | undefined {
  if (req.providerId) return undefined;
  const base = req.baseUrl.trim();
  if (!/^https?:\/\/[^/]/.test(base)) return { problem: "invalid_url" };
  if (!req.keyEnv && !/^https?:\/\/(localhost|127\.0\.0\.1)([:/]|$)/.test(base)) {
    return { problem: "key_required" };
  }
  if (base.includes("fail")) {
    return { problem: "unauthorized", status: 401, detail: "Incorrect API key provided: •••" };
  }
  return undefined;
}

/**
 * A half-second tone in three PCM parts, so there is something to play. A
 * base URL containing `slow` answers after a second with six seconds of
 * tone, to try stopping while waiting and while playing.
 */
export async function mockSpeak(
  req: SpeechRequest,
  onChunk: (chunk: SpeechChunk) => void,
  signal: AbortSignal,
): Promise<SpeechResult> {
  const problem = mockSpeechProblem(req);
  if (problem) return problem;
  if (!req.model.trim() || !req.voice.trim()) return { problem: "speech_incomplete" };
  const rate = 24000;
  const slow = req.baseUrl.includes("slow");
  if (slow) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (signal.aborted) throw signal.reason;
  }
  const samples = new Int16Array(slow ? rate * 6 : rate / 2);
  for (let i = 0; i < samples.length; i++) {
    const fade = Math.min(1, i / 600, (samples.length - i) / 600);
    samples[i] = Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 6000 * fade);
  }
  const bytes = new Uint8Array(samples.buffer);
  onChunk({ format: "pcm", sampleRate: rate, data: "" });
  const part = Math.ceil(bytes.length / 3 / 2) * 2;
  for (let offset = 0; offset < bytes.length; offset += part) {
    await new Promise((resolve) => setTimeout(resolve, 60));
    if (signal.aborted) throw signal.reason;
    let binary = "";
    for (const byte of bytes.subarray(offset, offset + part)) binary += String.fromCharCode(byte);
    onChunk({ data: btoa(binary) });
  }
  return {};
}

/** A base URL containing `session` has voice sessions, as codec.cpp's MOSS service does. */
export function mockSpeechSessionOpen(req: SpeechRequest): Promise<SpeechSessionResult> {
  const has = !mockSpeechProblem(req) && req.baseUrl.includes("session");
  return Promise.resolve({ id: has ? "tts_mock" : "", supported: has });
}

export function mockSpeechVoices(req: SpeechRequest): Promise<SpeechVoicesResult> {
  const problem = mockSpeechProblem(req);
  if (problem) return Promise.resolve({ voices: [], ...problem });
  if (req.baseUrl.includes("novoices")) {
    return Promise.resolve({ voices: [], problem: "not_found", status: 404 });
  }
  return Promise.resolve({
    voices: [
      { id: "alloy" },
      { id: "nova" },
      { id: "yj", name: "Yu Jie" },
      { id: "voice_8f3a", name: "Warm narrator" },
    ],
  });
}

export function mockPiModels(): AvailableModel[] {
  return [
    { provider: "magpie", id: "group/deepseek-flash", context: "1.0M" },
    { provider: "deepseek", id: "deepseek-flash", context: "1M" },
    { provider: "openrouter", id: "anthropic/claude-sonnet-4.5", context: "1M" },
  ];
}

// `?platform=windows` or `?platform=linux` previews that build; the default is
// macOS. Add `&login=unsupported` to preview Windows before 10 1809, where
// in-app sign-in is unavailable.
const query = new URLSearchParams(globalThis.location?.search ?? "");
const platformParam = query.get("platform");
const platform =
  platformParam === "windows" || platformParam === "linux" ? platformParam : "darwin";
const loginSupported = !(platform === "windows" && query.get("login") === "unsupported");

// `?lang=zh` or `?lang=en` previews that language as an explicit choice;
// otherwise the preview follows the browser's languages, as System does.
const langParam = query.get("lang");
if (langParam === "zh" || langParam === "en") settings.language = langParam;

// `?ui=N` starts at interface size N (`UI_SIZE_MIN` to `UI_SIZE_MAX`), like a
// saved setting.
const uiParam = Number(query.get("ui"));
if (Number.isInteger(uiParam) && uiParam >= UI_SIZE_MIN && uiParam <= UI_SIZE_MAX) {
  settings.uiFontSize = uiParam;
}

// `?settings=damaged` previews a settings file brandy kept as a backup at
// startup; `?settings=unreadable` previews one it cannot read.
const settingsState = query.get("settings");
const settingsPath = "/Users/you/.brandy-agent/settings.json";
const settingsBackup = `${settingsPath}.corrupt-20261201T090000.000000000Z`;
const settingsLoadError =
  "settings file could not be read; brandy will not overwrite it: open /Users/you/.brandy-agent/settings.json: permission denied";

/** Diagnostics for the preview, matching the `?settings=` state. */
export function mockDiagnostics(): Diagnostics {
  return {
    appVersion: "0.1.0-dev",
    platform,
    arch: "arm64",
    dataDir: "/Users/you/.brandy-agent",
    settings: settingsPath,
    pi,
    settingsError: settingsState === "unreadable" ? settingsLoadError : undefined,
    settingsBackup: settingsState === "damaged" ? settingsBackup : undefined,
    notes: [
      "Logs contain operational metadata only; prompts and credentials are never written.",
      "pi owns sessions, auth, models, and its own settings.",
    ],
  };
}

export function mockRuntimeDiagnostics(): string[] {
  return ["response_deadline", "malformed_response", "unexpected_exit"];
}

// Git trust for the preview: atlas is trusted, relay is a linked worktree that
// still needs trust, and notes is not a repository.
const mockRepos: Record<string, { root: string; commonDir?: string }> = {
  "/Users/you/Projects/atlas": { root: "/Users/you/Projects/atlas" },
  "/Users/you/Projects/relay": {
    root: "/Users/you/Projects/relay",
    commonDir: "/Users/you/Projects/relay-main/.git",
  },
};
const mockTrust: Record<string, string> = { "/Users/you/Projects/atlas": "trusted" };

export function mockWorkspaceTrust(path: string): TrustInfo {
  const repo = mockRepos[path];
  return {
    path,
    requiresTrust: false,
    resources: [],
    decision: "trusted",
    source: "none",
    effective: true,
    changed: false,
    gitAllowed: mockTrust[path] === "trusted",
    gitRoot: repo?.root,
    gitCommonDir: repo?.commonDir,
  };
}

export function mockSetTrust(path: string, decision: string): TrustInfo {
  if (decision === "trusted" || decision === "untrusted") mockTrust[path] = decision;
  else delete mockTrust[path];
  return mockWorkspaceTrust(path);
}

// Saved "Always allow" grants for the preview's Settings → Approvals.
let mockGrants: ApprovalGrants["grants"] = [
  {
    workspace: "/Users/you/Projects/atlas",
    tool: "bash",
    command: "npm install",
    created: "2026-12-01T09:30:00Z",
  },
  {
    workspace: "/Users/you/Projects/atlas",
    tool: "bash",
    command: "pnpm add -D vitest",
    created: "2026-12-02T14:05:00Z",
  },
];

export function mockApprovalGrants(): ApprovalGrants {
  return { grants: mockGrants.map((grant) => ({ ...grant })) };
}

export function mockRevokeApprovalGrant(workspace: string, tool: string, command: string): void {
  mockGrants = mockGrants.filter(
    (grant) => grant.workspace !== workspace || grant.tool !== tool || grant.command !== command,
  );
}

export function mockClearApprovalGrants(): void {
  mockGrants = [];
}

/** A believable first-run state for the browser-only UI dev server. */
export function mockBootstrap(): Bootstrap {
  const recents = [
    {
      path: "/Users/you/Projects/atlas",
      lastOpened: new Date(now - 1000 * 60 * 18).toISOString(),
    },
    {
      path: "/Users/you/Projects/relay",
      lastOpened: new Date(now - 1000 * 60 * 60 * 26).toISOString(),
    },
    {
      path: "/Users/you/Projects/notes",
      lastOpened: new Date(now - 1000 * 60 * 60 * 50).toISOString(),
    },
  ];
  // Windows project paths, to preview how their names are shown.
  if (platform === "windows") {
    recents.push(
      {
        path: "C:\\Users\\you\\Projects\\harbor",
        lastOpened: new Date(now - 1000 * 60 * 60 * 74).toISOString(),
      },
      {
        path: "\\\\nas\\team\\ledger\\",
        lastOpened: new Date(now - 1000 * 60 * 60 * 98).toISOString(),
      },
      { path: "D:\\", lastOpened: new Date(now - 1000 * 60 * 60 * 122).toISOString() },
    );
  }
  return {
    appName: "brandy",
    appVersion: "0.1.0-dev",
    platform,
    arch: "arm64",
    dataDir: "/Users/you/.brandy-agent",
    settings: { ...settings, permissions: { ...settings.permissions }, recents: [] },
    language: mockLanguage(),
    systemLanguage: mockSystemLanguage(),
    recents,
    pi,
    guard: {
      detected: [],
      active: !settings.permissions.disabled,
      force: settings.permissions.force,
      disabled: settings.permissions.disabled,
    },
    loginSupported,
    settingsPath,
    settingsRecovery:
      settingsState === "damaged"
        ? { backup: settingsBackup, reason: "parse settings: unexpected end of JSON input" }
        : undefined,
    settingsLoadError: settingsState === "unreadable" ? settingsLoadError : undefined,
  };
}

export const mockPiStatus: PiStatus = pi;
/** Layout preview of the thinking-off check: a short wait, then nothing to change. */
export const mockPrepareThinkingOff = (): Promise<ThinkingOffResult> =>
  new Promise((resolve) => setTimeout(() => resolve({ status: "ready" }), 1500));
export const mockMenuCommand = (): void => {};
export {
  mockAppendEntries,
  mockCloseSession,
  mockDeleteSession,
  mockEntries,
  mockListSessions,
  mockModels,
  mockDeleteMessages,
  mockNavigateTree,
  mockRead,
  mockReadEarlier,
  mockReplaceSession,
  mockRestoreMessages,
  mockSearchSessions,
  mockSlimContext,
  mockSlimStatus,
  mockStart,
  mockSummary,
  mockTree,
} from "./mock-chat";
export {
  mockCommit,
  mockDiff,
  mockDiscardHunks,
  mockGitStatus,
  mockHunks,
  mockStageFile,
  mockStageHunks,
  mockUnstageFile,
  mockUnstageHunks,
} from "./mock-git";
