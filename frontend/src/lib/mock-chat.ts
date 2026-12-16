import type {
  Cursor,
  Entry,
  Page,
  SearchHit,
  SessionInfo,
  StartRequest,
  Summary,
  Transcript,
} from "../mygo";
import type { AgentMessage } from "./pi-types";
import { oneLineTitle } from "./session-title";

const now = Date.now();
const atlas = "/Users/you/Projects/atlas";
const sessionDir = "/Users/you/.pi/agent/sessions/--Users-you-Projects-atlas--";
const firstSession: Summary = {
  path: `${sessionDir}/mock.jsonl`,
  id: "mock-session",
  title: "Fix cache invalidation on rename",
  cwd: atlas,
  createdAt: new Date(now - 1000 * 60 * 12).toISOString(),
  updatedAt: new Date(now - 1000 * 60 * 9).toISOString(),
};
const untitled: Summary = {
  ...firstSession,
  id: "mock-untitled",
  path: `${firstSession.path}.untitled`,
  title: "",
};

type MockSession = { summary: Summary; visibility: "history" | "search" | "live" };
const mockSessions = new Map<string, MockSession>([
  [firstSession.path, { summary: firstSession, visibility: "history" }],
  [untitled.path, { summary: untitled, visibility: "search" }],
]);
const mockPaths = new Map<string, string>();
const mockLeaves = new Map<string, string>();
// Entries a preview wrote to a session file after the fixture, by path.
const mockAppended = new Map<string, Entry[]>();
let nextSession = 0;

/** Appends entries to an open mock session's file, as pi writes them. */
export function mockAppendEntries(id: string, entries: Entry[]): void {
  const path = mockSessionPath(id);
  if (!path) return;
  mockAppended.set(path, [...(mockAppended.get(path) ?? []), ...entries]);
}

function sessionAt(path: string): MockSession {
  const session = mockSessions.get(path);
  if (!session) throw new Error(`Mock session not found: ${path}`);
  return session;
}

export function mockSessionPath(id: string): string | undefined {
  return mockPaths.get(id);
}

export function mockRenameSession(id: string, title: string): void {
  const path = mockSessionPath(id);
  if (!path) return;
  const session = sessionAt(path);
  session.summary = { ...session.summary, title, updatedAt: new Date().toISOString() };
}

export function mockDeleteSession(path: string): void {
  mockSessions.delete(path);
  mockAppended.delete(path);
}

export function mockCloseSession(id: string): void {
  const path = mockSessionPath(id);
  if (path && mockSessions.get(path)?.visibility === "live") {
    mockSessions.delete(path);
    mockAppended.delete(path);
  }
  mockPaths.delete(id);
  mockLeaves.delete(id);
}

const FIRST_PROMPT =
  "The cache invalidation is wrong when a file is renamed. Can you find the cause and fix it?";

const INSTALL_LOG = [
  "bun add v1.4.5",
  "Resolving dependencies",
  ...Array.from(
    { length: 480 },
    (_, i) => `  resolved @atlas/fixture-${String(i).padStart(3, "0")}@1.0.${i % 10}`,
  ),
  "",
  "installed @types/watcher@1.0.0",
  "",
  "482 packages installed [812.00ms]",
].join("\n");

function mockTranscript(path: string): Transcript {
  const { summary, visibility } = sessionAt(path);
  if (visibility === "search") {
    return {
      path,
      id: summary.id,
      cwd: summary.cwd,
      name: summary.title,
      firstMessage: "",
      leafId: "",
      entries: [],
    };
  }
  const entries: Entry[] = [
    {
      id: "u1",
      type: "message",
      role: "user",
      timestamp: new Date(now - 1000 * 60 * 12).toISOString(),
      message: {
        role: "user",
        content: FIRST_PROMPT,
      } satisfies AgentMessage,
    },
    {
      id: "a1",
      type: "message",
      role: "assistant",
      timestamp: new Date(now - 1000 * 60 * 11).toISOString(),
      message: {
        role: "assistant",
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        content: [
          {
            type: "thinking",
            thinking:
              "Renames surface as delete+add in the watcher. The cache keys by path, so the new path is missing until the directory scan.",
          },
          {
            type: "text",
            text: "I found it. The watcher treats a rename as a delete followed by an add, and the cache keys by absolute path. Let me confirm the event handling.",
          },
          {
            type: "toolCall",
            id: "call_1",
            name: "grep",
            arguments: { pattern: "rename|unlink|add", path: "src/cache" },
          },
        ],
        usage: {
          input: 18320,
          output: 214,
          cacheRead: 18200,
          cacheWrite: 0,
          totalTokens: 18534,
          cost: { input: 0.01, output: 0.01, cacheRead: 0.002, cacheWrite: 0, total: 0.022 },
        },
        stopReason: "toolUse",
        timestamp: now - 1000 * 60 * 11,
      } satisfies AgentMessage,
    },
    {
      id: "r1",
      type: "message",
      role: "toolResult",
      message: {
        role: "toolResult",
        toolCallId: "call_1",
        toolName: "grep",
        content: [
          {
            type: "text",
            text: 'src/cache/watch.ts:48:  if (event.kind === "rename") {\n    invalidate(event.oldPath)\n  }\nsrc/cache/watch.ts:61:  cache.set(event.path, entry)',
          },
        ],
        isError: false,
        durationMs: 42,
      } satisfies AgentMessage,
    },
    {
      id: "a2",
      type: "message",
      role: "assistant",
      message: {
        role: "assistant",
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        content: [
          {
            type: "text",
            text: "The rename branch invalidates only `oldPath`; the new path is never populated. I'll invalidate both sides and let the next read repopulate.",
          },
          {
            type: "toolCall",
            id: "call_2",
            name: "edit",
            arguments: { path: "src/cache/watch.ts", edits: [] },
          },
        ],
        stopReason: "toolUse",
        timestamp: now - 1000 * 60 * 10,
      } satisfies AgentMessage,
    },
    {
      id: "r2",
      type: "message",
      role: "toolResult",
      message: {
        role: "toolResult",
        toolCallId: "call_2",
        toolName: "edit",
        content: [{ type: "text", text: "Updated src/cache/watch.ts" }],
        details: {
          diff: '@@ -45,7 +45,8 @@\n   if (event.kind === "rename") {\n     invalidate(event.oldPath)\n+    invalidate(event.path)\n   }',
          patch: "",
        },
        isError: false,
        durationMs: 18,
      } satisfies AgentMessage,
    },
    {
      id: "a2b",
      type: "message",
      role: "assistant",
      message: {
        role: "assistant",
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        content: [
          { type: "text", text: "Installing the test helper before running the suite." },
          {
            type: "toolCall",
            id: "call_3",
            name: "bash",
            arguments: { command: "bun add -d @types/watcher" },
          },
        ],
        stopReason: "toolUse",
        timestamp: now - 1000 * 60 * 10,
      } satisfies AgentMessage,
    },
    // Auto mode: the AI check approved call_3; the badge reads this entry.
    {
      id: "ap3",
      type: "custom",
      customType: "brandy-agent-approval",
      data: {
        toolCallId: "call_3",
        tool: "bash",
        risk: "low",
        reason: "Adds a dev dependency in the project, as the user asked for a regression test.",
        model: "anthropic/claude-sonnet-4-5",
        cached: false,
      },
    },
    {
      id: "r3",
      type: "message",
      role: "toolResult",
      message: {
        role: "toolResult",
        toolCallId: "call_3",
        toolName: "bash",
        // Long enough for Show all and its transcript-height cap (docs-dev/testing.md).
        content: [{ type: "text", text: INSTALL_LOG }],
        isError: false,
        durationMs: 812,
      } satisfies AgentMessage,
    },
    {
      id: "a3",
      type: "message",
      role: "assistant",
      message: {
        role: "assistant",
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        content: [
          {
            type: "text",
            text: "Fixed. A rename now invalidates both the old and new path, so the next lookup misses and reloads from disk.\n\nI added a regression test that renames a cached file and asserts the new path is not served stale.",
          },
          // A second text block: Copy joins the blocks' Markdown source.
          {
            type: "text",
            text: "**Changed**\n\n- `src/cache/watch.ts`: invalidate `event.path` too\n\n```ts\ninvalidate(event.path)\n```",
          },
        ],
        stopReason: "stop",
        timestamp: now - 1000 * 60 * 9,
        usage: {
          input: 22100,
          output: 180,
          cacheRead: 21800,
          cacheWrite: 0,
          totalTokens: 22280,
          cost: { input: 0.012, output: 0.008, cacheRead: 0.002, cacheWrite: 0, total: 0.022 },
        },
      } satisfies AgentMessage,
    },
  ];
  const appended = mockAppended.get(path) ?? [];
  entries.push(...appended);
  return {
    path,
    id: summary.id,
    cwd: summary.cwd,
    name: summary.title,
    firstMessage: oneLineTitle(FIRST_PROMPT),
    leafId: appended.at(-1)?.id ?? "a3",
    entries,
    // The mock session has earlier pages; the offset counts them down.
    earlier: { before: "u1", offset: EARLIER_PAGES, header: summary.id },
    context: { system: 1800, tools: 7400, skills: 900, project: 2200 },
  };
}

const EARLIER_PAGES = 3;
const EARLIER_TURNS = 8;

/**
 * Reads the mock session like `Sessions.read` and `readAt`: an aborted read
 * rejects with the signal's reason.
 */
export async function mockRead(
  path: string,
  signal: AbortSignal,
  leafId = "",
): Promise<Transcript> {
  if (signal.aborted) throw signal.reason;
  const transcript = mockTranscript(path);
  if (!leafId || leafId === transcript.leafId) return transcript;

  // Preview history uses fixed, linear pages rather than Go's byte/entry limits.
  let page: Page = transcript;
  for (;;) {
    const index = page.entries.findIndex((entry) => entry.id === leafId);
    if (index !== -1) {
      return {
        ...transcript,
        leafId,
        entries: page.entries.slice(0, index + 1),
        earlier: page.earlier,
      };
    }
    if (!page.earlier) break;
    page = mockEarlierPage(page.earlier);
  }
  throw new Error("session leaf is not in the session file");
}

/**
 * An earlier page of the mock session: user and assistant turns from before
 * the shown history. An aborted read rejects, and a cursor from another
 * header fails like a rewritten file, as the Go call does.
 */
export async function mockReadEarlier(
  path: string,
  cursor: Cursor,
  signal: AbortSignal,
): Promise<Page> {
  if (signal.aborted) throw signal.reason;
  const { summary, visibility } = sessionAt(path);
  if (visibility === "search" || cursor.header !== summary.id)
    throw new Error("session history changed");
  return mockEarlierPage(cursor);
}

function mockEarlierPage(cursor: Cursor): Page {
  const page = cursor.offset;
  const entries: Entry[] = [];
  for (let i = 0; i < EARLIER_TURNS; i++) {
    const age = 1000 * 60 * (60 * page + 2 * (EARLIER_TURNS - i));
    const timestamp = new Date(now - age).toISOString();
    entries.push(
      {
        id: `p${page}-u${i}`,
        type: "message",
        role: "user",
        timestamp,
        message: { role: "user", content: `Earlier question ${page}.${i + 1}` },
      },
      {
        id: `p${page}-a${i}`,
        type: "message",
        role: "assistant",
        timestamp,
        message: {
          role: "assistant",
          provider: "anthropic",
          model: "claude-sonnet-4-5",
          content: [{ type: "text", text: `Earlier answer ${page}.${i + 1}` }],
          stopReason: "stop",
          timestamp: now - age,
        },
      },
    );
  }
  const earlier =
    page > 1 ? { before: `p${page}-u0`, offset: page - 1, header: cursor.header } : undefined;
  return { entries, earlier };
}

export function mockSummary(path: string): Summary {
  return { ...sessionAt(path).summary };
}

export function mockListSessions(workspace: string, limit: number): Summary[] {
  return [...mockSessions.values()]
    .filter(({ summary, visibility }) => summary.cwd === workspace && visibility === "history")
    .slice(0, limit)
    .map(({ summary }) => ({ ...summary }));
}

/**
 * Palette search hits. The second is a session without a name or user text
 * (an image-only prompt), whose list title is empty. An aborted search
 * rejects, as the Go call does.
 */
export async function mockSearchSessions(
  workspace: string,
  query: string,
  limit: number,
  signal: AbortSignal,
): Promise<SearchHit[]> {
  if (signal.aborted) throw signal.reason;
  return [...mockSessions.values()]
    .filter(({ summary, visibility }) => summary.cwd === workspace && visibility !== "live")
    .filter(
      ({ summary }) =>
        summary.id !== firstSession.id || summary.title.toLowerCase().includes(query.toLowerCase()),
    )
    .slice(0, limit)
    .map(({ summary }) =>
      summary.id === firstSession.id
        ? { ...summary, snippet: summary.title, titleOnly: true }
        : { ...summary, snippet: `…${query}…`, role: "assistant" },
    );
}

export function mockReplaceSession(id: string): SessionInfo {
  const path = mockSessionPath(id);
  if (!path) throw new Error(`Mock session is not open: ${id}`);
  const { cwd } = sessionAt(path).summary;
  mockCloseSession(id);
  return mockStart({ cwd }, id);
}

export function mockStart(req: StartRequest, appId?: string): SessionInfo {
  const serial = ++nextSession;
  const id = appId ?? `mock-run-${serial}`;
  const startedAt = new Date().toISOString();
  const file = req.path || `${sessionDir}/new-${serial}.jsonl`;
  if (!req.path) {
    const summary = {
      path: file,
      id: `mock-session-${nextSession}`,
      title: req.name ?? "",
      cwd: req.cwd ?? atlas,
      createdAt: startedAt,
      updatedAt: startedAt,
    };
    mockSessions.set(file, { summary, visibility: "live" });
  }
  const { summary, visibility } = sessionAt(file);
  mockPaths.set(id, file);
  return {
    id,
    piSessionId: summary.id,
    file,
    cwd: summary.cwd,
    name: summary.title,
    model: {
      id: "claude-sonnet-4-5",
      name: "Claude Sonnet 4.5",
      provider: "anthropic",
      api: "anthropic-messages",
      contextWindow: 200000,
      maxTokens: 16384,
      reasoning: true,
      input: ["text", "image"],
    },
    thinkingLevel: "medium",
    streaming: false,
    compacting: false,
    autoCompaction: true,
    messageCount: visibility === "search" ? 0 : 6,
    startedAt,
  };
}

function openTranscript(id: string): Transcript {
  const path = mockSessionPath(id);
  if (!path) throw new Error(`Mock session is not open: ${id}`);
  return mockTranscript(path);
}

function fixtureEntries(transcript: Transcript): Entry[] {
  const entries = [...transcript.entries];
  let cursor = transcript.earlier;
  while (cursor) {
    const page = mockEarlierPage(cursor);
    entries.unshift(...page.entries);
    cursor = page.earlier;
  }
  return entries;
}

export function mockEntries(id: string): unknown {
  const transcript = openTranscript(id);
  // Only the active leaf is simulated here; readAt supplies the fixture history.
  return { leafId: mockLeaves.get(id) ?? (transcript.leafId || null), entries: [] };
}

export function mockNavigateTree(id: string, leafId: string): void {
  const transcript = openTranscript(id);
  if (!fixtureEntries(transcript).some((entry) => entry.id === leafId)) {
    throw new Error("session leaf is not in the session file");
  }
  mockLeaves.set(id, leafId);
}

let nextDeletion = 0;

/**
 * Records a deletion like the bridge: a user message takes its turn, an
 * assistant message the results of its calls. Layout only; the bridge's
 * rules are tested against a real pi.
 */
export function mockDeleteMessages(id: string, entryId: string): void {
  const entries = fixtureEntries(openTranscript(id));
  const at = entries.findIndex((entry) => entry.id === entryId);
  const target = entries[at]?.message as AgentMessage | undefined;
  if (!target) throw new Error("This message is not on the current branch.");
  const ids = [entryId];
  const calls = new Set<string>();
  const collect = (msg: AgentMessage) => {
    if (msg.role !== "assistant") return;
    for (const block of msg.content) if (block.type === "toolCall") calls.add(block.id);
  };
  collect(target);
  for (const entry of entries.slice(at + 1)) {
    const msg = entry.message as AgentMessage | undefined;
    if (entry.type !== "message" || !msg) continue;
    if (msg.role === "toolResult" && calls.has(msg.toolCallId)) ids.push(entry.id);
    else if (target.role === "user" && msg.role !== "user") {
      ids.push(entry.id);
      collect(msg);
    } else if (msg.role === "user" || target.role === "assistant") break;
  }
  appendDeletion(id, { ids });
}

export function mockRestoreMessages(id: string, entryIds: string[]): void {
  appendDeletion(id, { restore: entryIds });
}

function appendDeletion(id: string, data: { ids?: string[]; restore?: string[] }): void {
  const entry: Entry = {
    id: `mock-delete-${++nextDeletion}`,
    type: "custom",
    customType: "brandy-agent-delete",
    data,
    timestamp: new Date().toISOString(),
  };
  mockAppendEntries(id, [entry]);
  mockLeaves.set(id, entry.id);
}

export function mockTree(id: string): unknown {
  const transcript = openTranscript(id);
  type Node = { entry: Entry; children: Node[] };
  const tree = fixtureEntries(transcript).reduceRight<Node[]>(
    (children, entry) => [{ entry, children }],
    [],
  );
  return { tree, leafId: mockLeaves.get(id) ?? (transcript.leafId || null) };
}

export function mockModels() {
  const base = {
    api: "anthropic-messages",
    contextWindow: 200000,
    maxTokens: 16384,
    reasoning: true,
    input: ["text", "image"],
  };
  return [
    { ...base, id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", provider: "anthropic" },
    {
      ...base,
      id: "claude-opus-4-1",
      name: "Claude Opus 4.1",
      provider: "anthropic",
      contextWindow: 200000,
    },
    { ...base, id: "gpt-5.2", name: "GPT-5.2", provider: "openai", api: "openai-responses" },
    {
      ...base,
      id: "gemini-3-pro",
      name: "Gemini 3 Pro",
      provider: "google",
      api: "google-generative-ai",
    },
    {
      ...base,
      id: "qwen3-local",
      name: "Qwen3 Local",
      provider: "local",
      api: "openai-completions",
      input: ["text"],
    },
  ];
}

export function mockGitStatus() {
  return {
    isRepo: true,
    root: "/Users/you/Projects/atlas",
    branch: "fix/cache-rename",
    upstream: "origin/fix/cache-rename",
    ahead: 1,
    behind: 0,
    needsTrust: false,
    files: [
      {
        path: "src/cache/watch.ts",
        status: "M",
        staged: false,
        additions: 2,
        deletions: 0,
        binary: false,
      },
      {
        path: "tests/cache.test.ts",
        status: "M",
        staged: false,
        additions: 18,
        deletions: 1,
        binary: false,
      },
      {
        path: "src/cache/index.ts",
        status: "D",
        staged: true,
        additions: 0,
        deletions: 12,
        binary: false,
      },
      {
        path: "src/cache/invalidate.ts",
        status: "A",
        staged: true,
        additions: 24,
        deletions: 0,
        binary: false,
      },
      {
        path: "src/cache/events.ts",
        oldPath: "src/cache/watch-events.ts",
        status: "R",
        staged: true,
        additions: 3,
        deletions: 1,
        binary: false,
      },
      {
        path: "src/cache/rename-fixture.ts",
        status: "??",
        staged: false,
        additions: 9,
        deletions: 0,
        binary: false,
      },
    ],
  };
}

export function mockDiff(_path: string) {
  return `@@ -45,7 +45,9 @@\n   if (event.kind === "rename") {\n     invalidate(event.oldPath)\n+    invalidate(event.newPath)\n+    cache.delete(event.newPath)\n   }\n\n@@ -60,4 +62,5 @@\n   cache.set(event.path, entry)\n+  // tests cover rename + invalidate\n }`;
}

/**
 * The slim preview the bridge would publish for a mock session: per turn,
 * newest first. Layout only; the bridge computes it from pi's projection.
 */
const MOCK_SLIM_TURNS = [
  [0, 1, 0, 1, 1800],
  [1, 2, 0, 1, 3400],
  [2, 3, 1, 2, 9600],
  [4, 4, 0, 3, 14200],
];
const mockSlimmed = new Map<string, number>();
let nextSlim = 0;

export function mockSlimStatus(id: string): string {
  const keep = mockSlimmed.get(id) ?? Infinity;
  return JSON.stringify({ turns: MOCK_SLIM_TURNS.filter(([age]) => age! < keep) });
}

/** Records a slim like the bridge and returns the new preview status. */
export function mockSlimContext(id: string, keep: number): string {
  const taken = MOCK_SLIM_TURNS.filter(
    ([age]) => age! >= keep && age! < (mockSlimmed.get(id) ?? Infinity),
  );
  if (taken.length > 0) {
    const sum = (i: number) => taken.reduce((total, turn) => total + turn[i]!, 0);
    const entry: Entry = {
      id: `mock-slim-${++nextSlim}`,
      type: "custom",
      customType: "brandy-agent-slim",
      data: { ids: [], keep, tools: sum(1), images: sum(2), thinking: sum(3), tokens: sum(4) },
      timestamp: new Date().toISOString(),
    };
    mockAppendEntries(id, [entry]);
    mockLeaves.set(id, entry.id);
    mockSlimmed.set(id, Math.min(keep, mockSlimmed.get(id) ?? Infinity));
  }
  return mockSlimStatus(id);
}
