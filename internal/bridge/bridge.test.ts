/// <reference types="bun" />
import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import loadExtension, { callModelOnce, cleanTitle, REASONING_HEADROOM, titleInput } from "./bridge";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Handler = (event: any, ctx: any) => any;

type Entry =
  | { type: "custom"; customType: string; data: unknown }
  | { type: "session_info"; name: string }
  | { type: "message"; message: { role: string; content: unknown } };

function loadBridge(overrides: Record<string, string> = {}) {
  const handlers = new Map<string, Handler>();
  const commands = new Map<string, Handler>();
  const activeTools: string[] = [];
  const entries: Entry[] = [];
  const names: string[] = [];
  const pi = {
    registerCommand(name: string, spec: { handler: Handler }) {
      commands.set(name, spec.handler);
    },
    on(name: string, handler: Handler) {
      handlers.set(name, handler);
    },
    getActiveTools: () => ["bash", "read"],
    setActiveTools: (tools: string[]) => activeTools.splice(0, activeTools.length, ...tools),
    appendEntry(customType: string, data: unknown) {
      entries.push({ type: "custom", customType, data });
    },
    // Like pi: append a session_info entry, then tell extensions.
    setSessionName(name: string) {
      names.push(name);
      entries.push({ type: "session_info", name });
      handlers.get("session_info_changed")?.({ type: "session_info_changed", name }, {});
    },
  };
  const env = {
    BRANDY_AGENT_GUARD: "on",
    BRANDY_AGENT_PERMISSION_MODE: "smart",
    BRANDY_AGENT_WORKSPACE: "/tmp",
    BRANDY_AGENT_SETTINGS_PATH: "",
    BRANDY_AGENT_COMPANION_ID: "",
    BRANDY_AGENT_COMPANION_SESSION_ID: "",
    PI_CODING_AGENT_DIR: "/home/someone/.brandy-agent/agent",
    BRANDY_AGENT_AUTO_TITLE: "off",
    ...overrides,
  };
  const original = Object.keys(env).map((key) => [key, process.env[key]] as const);
  try {
    Object.assign(process.env, env);
    loadExtension(pi as unknown as ExtensionAPI);
  } finally {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  return { handlers, commands, activeTools, entries, names };
}

function context(
  prompt: (title: string) => void,
  entries: Entry[] = [],
  id = "session-1",
  file = `/sessions/${id}.jsonl`,
) {
  const statuses = new Map<string, string | undefined>();
  return {
    hasUI: true,
    statuses,
    ui: {
      setStatus: (key: string, status?: string) => statuses.set(key, status),
      notify() {},
      select: async (title: string) => {
        prompt(title);
        return "Deny";
      },
    },
    sessionManager: {
      getBranch: () => entries,
      getEntries: () => entries,
      getSessionId: () => id,
      getSessionFile: () => file,
    },
    waitForIdle: async () => {},
  };
}

describe("bridge guard", () => {
  it("labels destructive shell commands instead of throwing", async () => {
    const { handlers } = loadBridge();
    let prompt = "";
    const result = await handlers.get("tool_call")!(
      { toolName: "bash", input: { command: "rm -rf /" } },
      context((title) => {
        prompt = title;
      }),
    );
    expect(prompt).toContain("recursive file removal");
    expect(result).toEqual({ block: true, reason: "Denied by the user." });
  });

  it("blocks mutating commands in plan mode", async () => {
    const { handlers, commands } = loadBridge();
    const ctx = context(() => {});
    await commands.get("brandy-agent-plan")!("on", ctx);
    const result = await handlers.get("tool_call")!(
      { toolName: "bash", input: { command: "mkdir /tmp/example" } },
      ctx,
    );
    expect(result.block).toBe(true);
    expect(result.reason).toContain("Plan mode");
  });
});

describe("bridge plan and path rules", () => {
  it("blocks git push in plan mode", async () => {
    const { handlers, commands } = loadBridge();
    const ctx = context(() => {});
    await commands.get("brandy-agent-plan")!("on", ctx);
    const result = await handlers.get("tool_call")!(
      { toolName: "bash", input: { command: "git push origin main" } },
      ctx,
    );
    expect(result.block).toBe(true);
    expect(result.reason).toContain("Plan mode");
  });

  it("asks before relative and $HOME paths outside the workspace", async () => {
    const { handlers } = loadBridge();
    for (const command of ["cat ../../etc/passwd", "cat $HOME/.ssh/id_rsa"]) {
      let prompt = "";
      const result = await handlers.get("tool_call")!(
        { toolName: "bash", input: { command } },
        context((title) => {
          prompt = title;
        }),
      );
      expect(prompt).toContain("outside the workspace");
      expect(result.reason).toBe("Denied by the user.");
    }
  });

  it("asks before reading a sensitive file inside the workspace", async () => {
    const { handlers } = loadBridge();
    let prompt = "";
    await handlers.get("tool_call")!(
      { toolName: "bash", input: { command: "cat .env" } },
      context((title) => {
        prompt = title;
      }),
    );
    expect(prompt).toContain("sensitive");
  });
});

async function callTool(toolName: string, input: Record<string, unknown>, hasUI = true) {
  const { handlers } = loadBridge();
  let prompt = "";
  const ctx = {
    ...context((title) => {
      prompt = title;
    }),
    hasUI,
  };
  const result = await handlers.get("tool_call")!({ toolName, input }, ctx);
  return { prompt, result };
}

describe("bridge read-tool path rules", () => {
  // Only the tool input is inspected; the handler never opens these paths.
  const sensitive: [string, Record<string, unknown>][] = [
    ["read", { path: ".env" }],
    ["read", { path: "config/.env.production" }],
    ["read", { path: "~/.ssh/id_ed25519" }],
    ["read", { path: "@~/.ssh/id_ed25519" }],
    ["read", { path: "/tmp/project/auth.json" }],
    ["read", { path: "~/.ssh/config" }],
    ["read", { path: "$HOME/.aws/config" }],
    ["read", { path: "~/.gnupg/private-keys-v1.d/key.key" }],
    ["read", { path: "file:///home/someone/.env" }],
    ["grep", { pattern: "KEY", path: "~/.aws" }],
    ["grep", { pattern: "KEY", glob: ".env*" }],
    ["grep", { pattern: "KEY", path: ".", glob: "**/id_*" }],
    ["grep", { pattern: "token", glob: "{src/*.ts,auth.json}" }],
    ["find", { pattern: "*", path: "~/.ssh" }],
    ["ls", { path: "~/.gnupg" }],
    ["ls", { path: "@.env" }],
    ["read", { path: "/home/someone/.brandy-agent/agent/models.json" }],
    ["read", { path: "/home/someone/.brandy-agent/agent/mcp.json" }],
    ["read", { path: "/home/someone/.brandy-agent/agent/auth.json" }],
    ["grep", { pattern: "apiKey", path: "/home/someone/.brandy-agent/agent", glob: "models.json" }],
    [
      "grep",
      { pattern: "token", path: "/home/someone/.brandy-agent", glob: "**/{mcp,models}.json" },
    ],
    ["grep", { pattern: "apiKey", path: "/home/someone/.brandy-agent/agent" }],
    ["grep", { pattern: "apiKey", path: "/home/someone/.brandy-agent" }],
    ["grep", { pattern: "apiKey", path: "/home/someone/.brandy-agent/agent", glob: "*.json" }],
    ["grep", { pattern: "apiKey", path: "/home/someone", glob: "!skills/**" }],
    ["grep", { pattern: "KEY", glob: "*.env" }],
    ["grep", { pattern: "KEY", glob: "**/*.env*" }],
    ["grep", { pattern: "KEY", glob: "*id_rsa" }],
    ["grep", { pattern: "KEY", glob: ".env.production" }],
    ["grep", { pattern: "KEY", glob: "config/.env.*" }],
    ["grep", { pattern: "BEGIN", path: "~" }],
    ["grep", { pattern: "BEGIN", path: "/" }],
    ["grep", { pattern: "BEGIN", path: "~", glob: "*.md" }],
    ["grep", { pattern: "BEGIN", path: "~", glob: "**/*.pub" }],
    ["grep", { pattern: "BEGIN", path: "~", glob: ".aws/*" }],
    ["grep", { pattern: "BEGIN", path: "~", glob: "!node_modules/**" }],
    ["read", { path: "C:\\ws\\.env" }],
    ["read", { path: "config\\.env.production" }],
    ["read", { path: "src\\id_rsa" }],
    ["read", { path: "repo\\.git\\config" }],
    ["grep", { pattern: "KEY", glob: "\\.env" }],
    ["grep", { pattern: "KEY", glob: "\\.env*" }],
    ["grep", { pattern: "BEGIN", path: "~", glob: "\\.ssh/\\id_*" }],
    ["grep", { pattern: "KEY", path: "~", glob: "\\.aws/\\credentials" }],
    ["grep", { pattern: "KEY", path: "/home/someone/.brandy-agent", glob: "agent/\\auth.json" }],
    ["read", { path: win32.resolve("C:\\ws", ".env") }],
    ["grep", { pattern: "key", path: "/home/someone/.brandy-agent", glob: "**/[/a]uth.json" }],
    [
      "grep",
      { pattern: "key", path: "/home/someone/.brandy-agent", glob: "**/agent/a[/u]th.json" },
    ],
    ["grep", { pattern: "KEY", glob: "**/[/.]env" }],
    ["grep", { pattern: "KEY", glob: "[!]]env" }],
    ["grep", { pattern: "KEY", glob: "**\\/.env*" }],
    ["grep", { pattern: "KEY", glob: "**\\/id_*" }],
    ["grep", { pattern: "KEY", glob: "sub\\/.env" }],
    ["grep", { pattern: "KEY", glob: "\\\\/.env" }],
    ["grep", { pattern: "KEY", glob: "[^]]env" }],
    ["grep", { pattern: "KEY", glob: "[!]-]env" }],
    ["grep", { pattern: "key", path: "/home/someone/.brandy-agent", glob: "**/[!]]uth.json" }],
    ["grep", { pattern: "key", path: "/home/someone/.brandy-agent", glob: "[^]]uth.json" }],
    ["edit", { path: win32.resolve("C:\\ws", "src", "id_rsa") }],
  ];

  for (const [toolName, input] of sensitive) {
    it(`asks for ${toolName} ${JSON.stringify(input)}`, async () => {
      const { prompt, result } = await callTool(toolName, input);
      expect(prompt).toContain(`Allow ${toolName}?`);
      expect(prompt).toContain("sensitive");
      expect(result).toEqual({ block: true, reason: "Denied by the user." });
    });

    it(`blocks ${toolName} ${JSON.stringify(input)} without a UI`, async () => {
      const { prompt, result } = await callTool(toolName, input, false);
      expect(prompt).toBe("");
      expect(result.block).toBe(true);
      expect(result.reason).toContain("no UI is available");
    });
  }

  const silent: [string, Record<string, unknown>][] = [
    ["read", { path: "src/a.ts" }],
    ["read", { path: "@src/a.ts" }],
    ["read", { path: "~/.brandy-agent/agent/skills/x/SKILL.md" }],
    ["read", { path: "/home/someone/.brandy-agent/agent/skills/x/SKILL.md" }],
    ["read", { path: "/home/someone/.brandy-agent/agent/npm/node_modules/pkg/skills/y/SKILL.md" }],
    ["read", { path: "/home/someone/.brandy-agent/agent/prompts/review.md" }],
    ["read", { path: "src/models.json" }],
    ["grep", { pattern: "apiKey", glob: "models.json" }],
    ["ls", { path: "/home/someone/.brandy-agent/agent" }],
    ["ls", { path: "/home/someone/.brandy-agent" }],
    ["find", { pattern: "*.md", path: "/home/someone/.brandy-agent/agent" }],
    ["grep", { pattern: "name", path: "/home/someone/.brandy-agent/agent", glob: "*.md" }],
    ["grep", { pattern: "name", path: "/home/someone/.brandy-agent/agent/skills" }],
    ["grep", { pattern: "TODO", glob: "*.ts" }],
    ["grep", { pattern: "TODO", glob: "**/*.md" }],
    ["grep", { pattern: "TODO", glob: "src/config.json" }],
    ["grep", { pattern: "TODO", path: "~", glob: "src/**/*.ts" }],
    ["grep", { pattern: "TODO", path: "~", glob: "src\\\\/*.ts" }],
    ["grep", { pattern: "TODO", path: "~", glob: "src\\/**\\/*.ts" }],
    ["grep", { pattern: "TODO", path: "~", glob: "./projects/*.md" }],
    ["read", { path: "/usr/share/doc/readme.md" }],
    ["read", { path: "../sibling/README.md" }],
    ["grep", { pattern: "TODO" }],
    ["grep", { pattern: "TODO", path: "src", glob: "*.json" }],
    ["grep", { pattern: "TODO", glob: "!.env*" }],
    ["grep", { pattern: "TODO", glob: "*" }],
    ["find", { pattern: "**/*.ts" }],
    ["ls", {}],
    ["ls", { path: "~" }],
  ];

  for (const [toolName, input] of silent) {
    it(`allows ${toolName} ${JSON.stringify(input)} silently`, async () => {
      for (const hasUI of [true, false]) {
        const { prompt, result } = await callTool(toolName, input, hasUI);
        expect(prompt).toBe("");
        expect(result).toBeUndefined();
      }
    });
  }

  it("compares agent and credential paths case-insensitively on macOS and Windows", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const cases: [string, Record<string, unknown>][] = [
      ["read", { path: "/home/someone/.BRANDY-AGENT/Agent/Models.JSON" }],
      ["read", { path: "/home/someone/.brandy-agent/agent/MCP.json" }],
      ["grep", { pattern: "apiKey", path: "/HOME/someone/.brandy-agent" }],
      [
        "grep",
        { pattern: "apiKey", path: "/home/someone/.brandy-agent/AGENT", glob: "MODELS.json" },
      ],
      ["read", { path: "~/.SSH/config" }],
    ];
    try {
      for (const os of ["darwin", "win32", "linux"]) {
        Object.defineProperty(process, "platform", { ...platform, value: os });
        const { handlers } = loadBridge();
        for (const [toolName, input] of cases) {
          let prompt = "";
          const result = await handlers.get("tool_call")!(
            { toolName, input },
            context((title) => {
              prompt = title;
            }),
          );
          if (os === "linux") {
            expect(prompt).toBe("");
            expect(result).toBeUndefined();
          } else {
            expect(prompt).toContain("sensitive");
            expect(result).toEqual({ block: true, reason: "Denied by the user." });
          }
        }
      }
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  it("reads backslashes in grep globs as separators on Windows", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    try {
      Object.defineProperty(process, "platform", { ...platform, value: "win32" });
      for (const glob of ["config\\.env", "src\\**\\id_*", "[\\.]env", "[!]]env"]) {
        const { handlers } = loadBridge();
        let prompt = "";
        await handlers.get("tool_call")!(
          { toolName: "grep", input: { pattern: "KEY", glob } },
          context((title) => {
            prompt = title;
          }),
        );
        expect(prompt).toContain("sensitive");
      }
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  it("shows the glob in the prompt", async () => {
    const { prompt } = await callTool("grep", { pattern: "KEY", path: "src", glob: ".env*" });
    expect(prompt).toContain("path: src");
    expect(prompt).toContain("glob: .env*");
    expect(prompt).toContain("search glob targets sensitive files");
  });

  it("strips a leading @ before the workspace check for edits", async () => {
    const outside = await callTool("write", { path: "@/etc/hosts" });
    expect(outside.prompt).toContain("outside the workspace");
    const inside = await callTool("edit", { path: "@src/a.ts" });
    expect(inside.prompt).toBe("");
    expect(inside.result).toBeUndefined();
  });
});

const companionId = "176bf29c-1ddf-4ed2-afc9-2ff46b2d6535";
const companionStatus = "brandy-agent:companion";
const marker: Entry = { type: "custom", customType: companionStatus, data: { id: companionId } };

function withCompanionSettings(run: (path: string, save: (prompt?: string) => void) => void) {
  const dir = mkdtempSync(join(tmpdir(), "brandy-agent-companions-"));
  try {
    const path = join(dir, "settings.json");
    const save = (prompt?: string) =>
      writeFileSync(
        path,
        JSON.stringify({ companions: prompt ? [{ id: companionId, prompt }] : [] }),
      );
    save("First persona prompt");
    run(path, save);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function startWithCompanionSettings(path: string) {
  return loadBridge({
    BRANDY_AGENT_SETTINGS_PATH: path,
    BRANDY_AGENT_COMPANION_ID: companionId,
    BRANDY_AGENT_COMPANION_SESSION_ID: "session-1",
  });
}

describe("bridge companions", () => {
  it("stores only the id and snapshots settings once per run for request-only context", () => {
    withCompanionSettings((path, save) => {
      const { handlers, entries } = startWithCompanionSettings(path);
      const ctx = context(() => {}, entries);
      handlers.get("session_start")!({ reason: "startup" }, ctx);
      expect(entries).toEqual([marker]);
      expect(ctx.statuses.get(companionStatus)).toBe(companionId);
      const event = { systemPromptOptions: { sections: {} } };
      const request = {
        messages: [
          {
            role: "system",
            content: "Default prompt",
            sections: { "later-extension": "Other instructions" },
            toolsAdded: [{ name: "read" }],
          },
          { role: "system", sections: { "another-section": "Keep this patch" } },
          { role: "user", content: "Hello" },
        ],
      };
      const decorate = handlers.get("context_with_system")!;
      expect(handlers.get("before_agent_start")!(event, ctx)).toBeUndefined();
      expect(event.systemPromptOptions.sections).toEqual({});
      const first = decorate(request, ctx);
      expect(first.messages).toEqual([
        {
          ...request.messages[0],
          sections: {
            "later-extension": "Other instructions",
            "brandy-agent-companion":
              "<brandy-agent-companion>\nFirst persona prompt\n</brandy-agent-companion>",
          },
        },
        ...request.messages.slice(1),
      ]);
      expect(request.messages[0].sections).toEqual({ "later-extension": "Other instructions" });
      save("Updated persona prompt");
      expect(decorate(request, ctx)).toEqual(first);
      handlers.get("agent_settled")!({}, ctx);
      expect(decorate(request, ctx)).toBeUndefined();
      handlers.get("before_agent_start")!(event, ctx);
      expect(decorate(request, ctx).messages[0].sections["brandy-agent-companion"]).toContain(
        "Updated persona prompt",
      );
      save();
      handlers.get("before_agent_start")!(event, ctx);
      expect(decorate(request, ctx)).toBeUndefined();
      expect(ctx.statuses.get(companionStatus)).toBeUndefined();
      // The first prompt also saves the session's permission mode.
      expect(entries).toEqual([marker, modeEntry("smart")]);
    });
  });

  it("restores marked history across reload, resume, and fork/clone without re-appending", () => {
    withCompanionSettings((path) => {
      for (const reason of ["reload", "resume", "fork"]) {
        const { handlers, entries } = loadBridge({ BRANDY_AGENT_SETTINGS_PATH: path });
        const ctx = context(() => {}, [marker], "replacement");
        handlers.get("session_start")!({ reason }, ctx);
        expect(entries).toEqual([]);
        expect(ctx.statuses.get(companionStatus)).toBe(companionId);
        handlers.get("before_agent_start")!({}, ctx);
        const result = handlers.get("context_with_system")!(
          { messages: [{ role: "system" }] },
          ctx,
        );
        expect(result.messages[0].sections["brandy-agent-companion"]).toContain(
          "First persona prompt",
        );
      }
    });
  });

  it("does not seed an unmarked resume, native new session, or fork/clone", () => {
    withCompanionSettings((path) => {
      for (const reason of ["startup", "reload", "resume", "new", "fork"]) {
        // Pi rebuilds the extension runtime for session replacement, but the env survives.
        const { handlers, entries } = startWithCompanionSettings(path);
        const ctx = context(() => {}, entries, reason === "startup" ? "another-id" : "session-1");
        ctx.statuses.set(companionStatus, "previous-status");
        handlers.get("session_start")!({ reason }, ctx);
        expect(entries).toEqual([]);
        expect(ctx.statuses.get(companionStatus)).toBeUndefined();
        expect(
          handlers.get("before_agent_start")!({ systemPrompt: "System" }, ctx),
        ).toBeUndefined();
      }
    });
  });

  it("keeps deleted and unreadable personas inactive in resumed history", () => {
    withCompanionSettings((path, save) => {
      save();
      for (const corrupt of [false, true]) {
        if (corrupt) writeFileSync(path, "{");
        const { handlers } = loadBridge({ BRANDY_AGENT_SETTINGS_PATH: path });
        const ctx = context(() => {}, [marker]);
        handlers.get("session_start")!({ reason: "startup" }, ctx);
        expect(ctx.statuses.has(companionStatus)).toBe(true);
        expect(ctx.statuses.get(companionStatus)).toBeUndefined();
        expect(
          handlers.get("before_agent_start")!({ systemPrompt: "System" }, ctx),
        ).toBeUndefined();
      }
    });
  });

  it("preserves plan instructions and tool blocking alongside the persona", async () => {
    const dir = mkdtempSync(join(tmpdir(), "brandy-agent-companion-plan-"));
    try {
      const path = join(dir, "settings.json");
      writeFileSync(
        path,
        JSON.stringify({ companions: [{ id: companionId, prompt: "A persona" }] }),
      );
      const { handlers, commands, entries } = startWithCompanionSettings(path);
      const ctx = context(() => {}, entries);
      handlers.get("session_start")!({ reason: "startup" }, ctx);
      await commands.get("brandy-agent-plan")!("on", ctx);
      const event = { systemPrompt: "Base instructions", systemPromptOptions: { sections: {} } };
      expect(handlers.get("before_agent_start")!(event, ctx)).toBeUndefined();
      expect(event.systemPromptOptions.sections).toEqual({
        "brandy-agent-plan": expect.stringContaining("Plan mode is active."),
      });
      const result = handlers.get("context_with_system")!(
        {
          messages: [
            {
              role: "system",
              content: event.systemPrompt,
              sections: event.systemPromptOptions.sections,
            },
          ],
        },
        ctx,
      );
      expect(result.messages[0]).toMatchObject({
        content: "Base instructions",
        sections: {
          "brandy-agent-plan": expect.stringContaining("Plan mode is active."),
          "brandy-agent-companion": expect.stringContaining("A persona"),
        },
      });
      expect(await handlers.get("tool_call")!({ toolName: "write", input: {} }, ctx)).toMatchObject(
        {
          block: true,
          reason: expect.stringContaining("Plan mode"),
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const guardStatus = "brandy-agent:guard";
const modeEntry = (mode: string): Entry => ({
  type: "custom",
  customType: "brandy-agent-permissions",
  data: { mode },
});
const flagged = { toolName: "bash", input: { command: "rm -rf build" } };
const silent = { toolName: "read", input: { path: "src/a.ts" } };

function resetCarry() {
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("brandy-agent.permission-mode")];
}

/** Runs a tool call and reports whether the user was asked and the result. */
async function decide(handlers: Map<string, Handler>, ctx: any, call: object) {
  let asked = false;
  const select = ctx.ui.select;
  ctx.ui.select = async (title: string) => {
    asked = true;
    return select(title);
  };
  try {
    const result = await handlers.get("tool_call")!(call, ctx);
    return { asked, result };
  } finally {
    ctx.ui.select = select;
  }
}

describe("bridge permission modes", () => {
  it("restores a saved mode and otherwise uses the env default", () => {
    const cases: [string, Entry[], string, string][] = [
      ["no entry, default smart", [], "smart", "smart"],
      ["no entry, default allow", [], "allow", "allow"],
      ["saved allow over default smart", [modeEntry("allow")], "smart", "allow"],
      ["saved smart over default allow", [modeEntry("smart")], "allow", "smart"],
      ["latest entry wins", [modeEntry("allow"), modeEntry("smart")], "allow", "smart"],
      ["invalid saved mode", [modeEntry("ask")], "allow", "allow"],
      ["invalid env mode", [], "ask", "smart"],
    ];
    for (const [name, saved, envMode, want] of cases) {
      for (const reason of ["startup", "resume", "reload"]) {
        resetCarry();
        const { handlers, entries } = loadBridge({ BRANDY_AGENT_PERMISSION_MODE: envMode });
        const ctx = context(() => {}, saved);
        handlers.get("session_start")!({ reason }, ctx);
        expect(ctx.statuses.get(guardStatus), `${name} (${reason})`).toBe(want);
        expect(entries, `${name} (${reason})`).toEqual([]);
      }
    }
  });

  it("saves the mode with the first prompt only, never on open", () => {
    for (const [saved, appended] of [
      [[], [modeEntry("smart")]],
      [[modeEntry("allow")], []],
    ] as [Entry[], Entry[]][]) {
      resetCarry();
      const { handlers, entries } = loadBridge();
      const ctx = context(() => {}, saved);
      handlers.get("session_start")!({ reason: "startup" }, ctx);
      expect(entries).toEqual([]);
      handlers.get("before_agent_start")!({ systemPrompt: "System" }, ctx);
      handlers.get("before_agent_start")!({ systemPrompt: "System" }, ctx);
      expect(entries).toEqual(appended);
    }
  });

  it("switches with the command and saves the choice", async () => {
    resetCarry();
    const { handlers, commands, entries } = loadBridge();
    const ctx = context(() => {}, entries);
    handlers.get("session_start")!({ reason: "startup" }, ctx);
    expect((await decide(handlers, ctx, flagged)).asked).toBe(true);
    await commands.get("brandy-agent-permissions")!("allow", ctx);
    expect(ctx.statuses.get(guardStatus)).toBe("allow");
    expect(entries).toEqual([modeEntry("allow")]);
    expect(await decide(handlers, ctx, flagged)).toEqual({ asked: false, result: undefined });
    // Already saved: the first prompt adds nothing.
    handlers.get("before_agent_start")!({ systemPrompt: "System" }, ctx);
    expect(entries).toEqual([modeEntry("allow")]);
    await commands.get("brandy-agent-permissions")!("smart", ctx);
    expect(ctx.statuses.get(guardStatus)).toBe("smart");
    expect(entries).toEqual([modeEntry("allow"), modeEntry("smart")]);
    expect((await decide(handlers, ctx, flagged)).asked).toBe(true);
  });

  it("ignores invalid values and a closed gate", async () => {
    for (const [gate, value] of [
      ["on", "ask"],
      ["on", "auto"],
      ["on", ""],
      ["off", "allow"],
      ["off", "smart"],
    ]) {
      resetCarry();
      const { handlers, commands, entries } = loadBridge({ BRANDY_AGENT_GUARD: gate });
      const ctx = context(() => {}, entries);
      handlers.get("session_start")!({ reason: "startup" }, ctx);
      await commands.get("brandy-agent-permissions")!(value, ctx);
      expect(entries, `${gate} ${value}`).toEqual([]);
      expect(ctx.statuses.get(guardStatus), `${gate} ${value}`).toBe(
        gate === "on" ? "smart" : undefined,
      );
    }
  });

  it("applies a switch made during a run to the next tool call", async () => {
    resetCarry();
    const { handlers, commands, entries } = loadBridge();
    let answer: (choice: string) => void = () => {};
    let asked = 0;
    const ctx = context(() => {}, entries);
    ctx.ui.select = (async () => {
      asked++;
      return new Promise<string>((resolve) => {
        answer = resolve;
      });
    }) as typeof ctx.ui.select;
    handlers.get("session_start")!({ reason: "startup" }, ctx);
    handlers.get("before_agent_start")!({ systemPrompt: "System" }, ctx);
    const pending = handlers.get("tool_call")!(flagged, ctx);
    await Promise.resolve();
    expect(asked).toBe(1);
    // The open dialog keeps its question; its answer still decides this call.
    await commands.get("brandy-agent-permissions")!("allow", ctx);
    answer("Deny");
    expect(await pending).toEqual({ block: true, reason: "Denied by the user." });
    expect(await handlers.get("tool_call")!(flagged, ctx)).toBeUndefined();
    expect(asked).toBe(1);
  });

  it("keeps the mode across tree navigation", async () => {
    resetCarry();
    const { handlers, commands, entries } = loadBridge();
    const ctx = context(() => {}, entries);
    handlers.get("session_start")!({ reason: "startup" }, ctx);
    await commands.get("brandy-agent-permissions")!("allow", ctx);
    ctx.statuses.clear();
    handlers.get("session_tree")!({ newLeafId: "a", oldLeafId: "b" }, ctx);
    expect(ctx.statuses.get(guardStatus)).toBe("allow");
    expect(await decide(handlers, ctx, flagged)).toEqual({ asked: false, result: undefined });
  });

  it("carries the source mode into a fork or clone", async () => {
    for (const copied of [[], [modeEntry("smart")]] as Entry[][]) {
      resetCarry();
      const source = loadBridge();
      const sourceCtx = context(() => {}, source.entries, "source", "/sessions/source.jsonl");
      source.handlers.get("session_start")!({ reason: "startup" }, sourceCtx);
      await source.commands.get("brandy-agent-permissions")!("allow", sourceCtx);
      // pi replaces the extension instance; the env still names the default.
      const fork = loadBridge();
      const forkCtx = context(() => {}, [...copied], "fork", "/sessions/fork.jsonl");
      fork.handlers.get("session_start")!(
        { reason: "fork", previousSessionFile: "/sessions/source.jsonl" },
        forkCtx,
      );
      expect(forkCtx.statuses.get(guardStatus)).toBe("allow");
      expect(fork.entries).toEqual([modeEntry("allow")]);
      fork.handlers.get("before_agent_start")!({ systemPrompt: "System" }, forkCtx);
      expect(fork.entries).toEqual([modeEntry("allow")]);
      expect(await decide(fork.handlers, forkCtx, flagged)).toEqual({
        asked: false,
        result: undefined,
      });
    }
  });

  it("does not carry a mode from another session file", () => {
    resetCarry();
    const source = loadBridge();
    const sourceCtx = context(() => {}, [modeEntry("allow")], "source", "/sessions/source.jsonl");
    source.handlers.get("session_start")!({ reason: "startup" }, sourceCtx);
    const fork = loadBridge();
    const forkCtx = context(() => {}, [], "fork", "/sessions/fork.jsonl");
    fork.handlers.get("session_start")!(
      { reason: "fork", previousSessionFile: "/sessions/elsewhere.jsonl" },
      forkCtx,
    );
    expect(forkCtx.statuses.get(guardStatus)).toBe("smart");
    expect(fork.entries).toEqual([]);
  });

  it("runs every call in Full access, but plan mode still blocks", async () => {
    resetCarry();
    const { handlers, commands } = loadBridge({ BRANDY_AGENT_PERMISSION_MODE: "allow" });
    for (const hasUI of [true, false]) {
      const ctx = { ...context(() => {}), hasUI };
      handlers.get("session_start")!({ reason: "startup" }, ctx);
      for (const call of [
        flagged,
        silent,
        { toolName: "read", input: { path: "~/.ssh/id_rsa" } },
        { toolName: "write", input: { path: "/etc/hosts" } },
        { toolName: "deploy_app", input: {} },
      ]) {
        expect(await decide(handlers, ctx, call)).toEqual({ asked: false, result: undefined });
      }
    }
    const ctx = context(() => {});
    await commands.get("brandy-agent-plan")!("on", ctx);
    for (const call of [
      { toolName: "bash", input: { command: "mkdir out" } },
      { toolName: "write", input: { path: "a.ts" } },
    ]) {
      const { asked, result } = await decide(handlers, ctx, call);
      expect(asked).toBe(false);
      expect(result).toMatchObject({ block: true, reason: expect.stringContaining("Plan mode") });
    }
  });

  it("never asks with the gate off, in any mode", async () => {
    for (const mode of ["smart", "allow"]) {
      resetCarry();
      const { handlers } = loadBridge({
        BRANDY_AGENT_GUARD: "off",
        BRANDY_AGENT_PERMISSION_MODE: mode,
      });
      const ctx = context(() => {});
      handlers.get("session_start")!({ reason: "startup" }, ctx);
      expect(ctx.statuses.has(guardStatus)).toBe(true);
      expect(ctx.statuses.get(guardStatus)).toBeUndefined();
      expect(await decide(handlers, ctx, flagged)).toEqual({ asked: false, result: undefined });
    }
  });

  it("treats a removed or unknown gate value as off", async () => {
    for (const value of ["smart", "ask", "allow", ""]) {
      resetCarry();
      const { handlers } = loadBridge({ BRANDY_AGENT_GUARD: value });
      const ctx = context(() => {});
      handlers.get("session_start")!({ reason: "startup" }, ctx);
      expect(await decide(handlers, ctx, flagged), value).toEqual({
        asked: false,
        result: undefined,
      });
    }
  });
});

type ModelCall = {
  model: any;
  context: any;
  options: any;
  resolve: (message: unknown) => void;
  reject: (error: unknown) => void;
};

function fakeModel(model: any = { provider: "test", id: "model-1", reasoning: false }) {
  const calls: ModelCall[] = [];
  const modelRegistry = {
    streamSimple(model: any, context: any, options: any) {
      let resolve!: (message: unknown) => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      calls.push({ model, context, options, resolve, reject });
      return { result: () => promise };
    },
  };
  return { calls, model, modelRegistry };
}

const reply = (text: string, extra: Record<string, unknown> = {}) => ({
  role: "assistant",
  content: [{ type: "text", text }],
  stopReason: "stop",
  ...extra,
});

const message = (role: string, content: unknown): Entry => ({
  type: "message",
  message: { role, content },
});

// Runs every queued microtask and the promise chain behind a resolved call.
const settleTasks = () => new Promise((resolve) => setImmediate(resolve));

function titleSession(
  options: {
    env?: Record<string, string>;
    reason?: string;
    entries?: Entry[];
    model?: any;
    ctx?: Record<string, unknown>;
  } = {},
) {
  const bridge = loadBridge({ BRANDY_AGENT_AUTO_TITLE: "on", ...options.env });
  bridge.entries.push(...(options.entries ?? []));
  const fake = fakeModel(options.model);
  const notes: unknown[] = [];
  const base = context(() => {}, bridge.entries);
  const ctx = {
    ...base,
    ui: { ...base.ui, notify: (...args: unknown[]) => notes.push(args) },
    model: fake.model,
    modelRegistry: fake.modelRegistry,
    ...options.ctx,
  };
  bridge.handlers.get("session_start")!({ reason: options.reason ?? "startup" }, ctx);
  const exchange = (user = "Fix the cache bug", assistant = "I fixed the cache bug.") =>
    bridge.entries.push(
      message("user", [{ type: "text", text: user }]),
      message("assistant", [{ type: "text", text: assistant }]),
    );
  const settle = (aborted = false) =>
    bridge.handlers.get("agent_settled")!({ type: "agent_settled", aborted }, ctx);
  return { ...bridge, ctx, fake, notes, exchange, settle };
}

describe("bridge session titles", () => {
  it("titles a new session once after its first exchange without blocking settle", async () => {
    const session = titleSession();
    session.exchange();
    expect(session.settle()).toBeUndefined();
    expect(session.fake.calls).toHaveLength(1);
    expect(session.names).toEqual([]);
    session.fake.calls[0].resolve(reply("Fix cache bug."));
    await settleTasks();
    expect(session.names).toEqual(["Fix cache bug"]);
    expect(session.entries.at(-1)).toEqual({ type: "session_info", name: "Fix cache bug" });
    session.exchange("Thanks", "You're welcome.");
    session.settle();
    expect(session.fake.calls).toHaveLength(1);
    expect(session.notes).toEqual([]);
  });

  it("asks the session model without cache or reasoning", () => {
    const session = titleSession();
    session.exchange();
    session.settle();
    const [call] = session.fake.calls;
    expect(call.model).toBe(session.fake.model);
    expect(call.context.systemPrompt).toContain("You name chat sessions");
    expect(call.options).toEqual({
      maxTokens: 64,
      signal: expect.any(AbortSignal),
      cacheRetention: "none",
      sessionId: expect.any(String),
    });
    expect("reasoning" in call.options).toBe(false);
  });

  it("asks a reasoning model for minimal reasoning with headroom", () => {
    const session = titleSession({ model: { provider: "test", id: "r1", reasoning: true } });
    session.exchange();
    session.settle();
    expect(session.fake.calls[0].options.reasoning).toBe("minimal");
    expect(session.fake.calls[0].options.maxTokens).toBe(64 + REASONING_HEADROOM);
  });

  it("sends only the first user text and the final assistant text", () => {
    const session = titleSession({
      entries: [{ type: "custom", customType: "brandy-agent:companion", data: { id: "x" } }],
    });
    session.entries.push(
      message("user", [
        { type: "text", text: "Why is the cache stale?" },
        { type: "image", data: "aW1hZ2U=", mimeType: "image/png" },
      ]),
      message("assistant", [
        { type: "thinking", thinking: "secret reasoning" },
        { type: "text", text: "Let me look." },
        { type: "toolCall", id: "t1", name: "read", arguments: { path: "cache.ts" } },
      ]),
      message("toolResult", [{ type: "text", text: "file contents" }]),
      message("assistant", [{ type: "text", text: "The TTL was never reset." }]),
    );
    session.settle();
    const sent = session.fake.calls[0].context.messages;
    expect(sent).toEqual([
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "<user_message>\nWhy is the cache stale?\n</user_message>\n<assistant_reply>\nThe TTL was never reset.\n</assistant_reply>",
          },
        ],
        timestamp: expect.any(Number),
      },
    ]);
  });

  it("caps each text at 1,500 code points", () => {
    for (const unit of ["a", "汉", "😀"]) {
      const long = unit.repeat(3000);
      const input = titleInput([
        message("user", long),
        message("assistant", [{ type: "text", text: long }]),
      ])!;
      const capped = `${unit.repeat(1500)} [truncated]`;
      expect(input).toBe(
        `<user_message>\n${capped}\n</user_message>\n<assistant_reply>\n${capped}\n</assistant_reply>`,
      );
    }
    expect(
      titleInput([message("user", "hi"), message("assistant", [{ type: "text", text: "ok" }])]),
    ).toBe("<user_message>\nhi\n</user_message>\n<assistant_reply>\nok\n</assistant_reply>");
  });

  it("makes one attempt, also after a failure", async () => {
    const session = titleSession();
    session.exchange();
    session.settle();
    session.fake.calls[0].resolve(reply("", { stopReason: "error", errorMessage: "401" }));
    await settleTasks();
    session.exchange("Again", "Done.");
    session.settle();
    expect(session.fake.calls).toHaveLength(1);
    expect(session.names).toEqual([]);
  });

  it("waits for a run that was not aborted and has text", () => {
    const session = titleSession();
    session.exchange();
    session.settle(true);
    expect(session.fake.calls).toHaveLength(0);
    session.settle();
    expect(session.fake.calls).toHaveLength(1);

    const empty = titleSession();
    empty.entries.push(message("user", [{ type: "image", data: "x", mimeType: "image/png" }]));
    empty.settle();
    empty.entries.push(
      message("user", "Describe it"),
      message("assistant", [{ type: "toolCall" }]),
    );
    empty.settle();
    expect(empty.fake.calls).toHaveLength(0);
    empty.entries.push(message("assistant", [{ type: "text", text: "A cat." }]));
    empty.settle();
    expect(empty.fake.calls).toHaveLength(1);
  });

  it("never titles resumed, reloaded, forked, named, or switched-off sessions", () => {
    const history = [
      message("user", "Old question"),
      message("assistant", [{ type: "text", text: "Old answer" }]),
    ];
    const cases: [string, Parameters<typeof titleSession>[0]][] = [
      ["resume", { reason: "resume", entries: history }],
      ["reload", { reason: "reload", entries: history }],
      ["startup with history", { reason: "startup", entries: history }],
      ["fork or clone", { reason: "fork" }],
      ["named before the first message", { entries: [{ type: "session_info", name: "Mine" }] }],
      ["cleared name", { entries: [{ type: "session_info", name: "" }] }],
      ["switched off", { env: { BRANDY_AGENT_AUTO_TITLE: "off" } }],
      ["unset", { env: { BRANDY_AGENT_AUTO_TITLE: "" } }],
    ];
    for (const [name, options] of cases) {
      const session = titleSession(options);
      session.exchange();
      session.settle();
      expect(session.fake.calls, name).toHaveLength(0);
    }
  });

  it("does not ask after a rename during the first run", () => {
    const session = titleSession();
    session.entries.push({ type: "session_info", name: "Mine" });
    session.handlers.get("session_info_changed")!({ name: "Mine" }, session.ctx);
    session.exchange();
    session.settle();
    expect(session.fake.calls).toHaveLength(0);
  });

  it("drops the title when the user renames while it is generated", async () => {
    const session = titleSession();
    session.exchange();
    session.settle();
    session.entries.push({ type: "session_info", name: "Mine" });
    session.handlers.get("session_info_changed")!({ name: "Mine" }, session.ctx);
    expect(session.fake.calls[0].options.signal.aborted).toBe(true);
    session.fake.calls[0].resolve(reply("Generated"));
    await settleTasks();
    expect(session.names).toEqual([]);
  });

  it("drops the title when a name appears without an event", async () => {
    const session = titleSession();
    session.exchange();
    session.settle();
    session.entries.push({ type: "session_info", name: "" });
    session.fake.calls[0].resolve(reply("Generated"));
    await settleTasks();
    expect(session.names).toEqual([]);
  });

  it("cancels the call when the session shuts down", async () => {
    const session = titleSession();
    session.exchange();
    session.settle();
    session.handlers.get("session_shutdown")!({ type: "session_shutdown" }, session.ctx);
    expect(session.fake.calls[0].options.signal.aborted).toBe(true);
    session.fake.calls[0].resolve(reply("Generated"));
    await settleTasks();
    expect(session.names).toEqual([]);
  });

  it("fails silently", async () => {
    const outcomes: [string, (call: ModelCall) => void][] = [
      ["error", (call) => call.resolve(reply("x", { stopReason: "error" }))],
      ["length", (call) => call.resolve(reply("Fix the", { stopReason: "length" }))],
      ["aborted", (call) => call.resolve(reply("x", { stopReason: "aborted" }))],
      ["errorMessage", (call) => call.resolve(reply("x", { errorMessage: "bad key" }))],
      ["throw", (call) => call.reject(new Error("network"))],
      ["empty", (call) => call.resolve(reply("  "))],
      ["unusable title", (call) => call.resolve(reply("word ".repeat(20)))],
    ];
    for (const [name, outcome] of outcomes) {
      const session = titleSession();
      session.exchange();
      session.settle();
      const before = session.entries.length;
      outcome(session.fake.calls[0]);
      await settleTasks();
      expect(session.names, name).toEqual([]);
      expect(session.entries.length, name).toBe(before);
      expect(session.notes, name).toEqual([]);
      expect(session.fake.calls, name).toHaveLength(1);
    }
    for (const ctx of [{ modelRegistry: undefined }, { model: undefined }]) {
      const session = titleSession({ ctx });
      session.exchange();
      session.settle();
      await settleTasks();
      expect(session.names).toEqual([]);
      expect(session.notes).toEqual([]);
    }
  });
});

describe("cleanTitle", () => {
  it("keeps a plain one-line title", () => {
    const cases: [string, string | undefined][] = [
      ["Fix login bug.", "Fix login bug"],
      ["Title: Cache fix", "Cache fix"],
      ["标题：修复缓存", "修复缓存"],
      ["**Cache fix**", "Cache fix"],
      ["# Cache fix", "Cache fix"],
      ['"Cache fix"', "Cache fix"],
      ["「修复登录」。", "修复登录"],
      ["《登录问题》", "登录问题"],
      ["`make check` fails", "`make check` fails"],
      ["<think>a\nb</think>\nCache fix", "Cache fix"],
      ["\n\nFirst line\nSecond line", "First line"],
      ["Cache   fix\tnow", "Cache fix now"],
      ["Why does it fail?", "Why does it fail"],
      ["a".repeat(50), "a".repeat(50)],
      ["a".repeat(51), undefined],
      ["", undefined],
      ["  \n ", undefined],
      ["...", undefined],
      ["bad\u0007title", undefined],
    ];
    for (const [input, want] of cases) expect(cleanTitle(input), JSON.stringify(input)).toBe(want);
  });
});

describe("callModelOnce", () => {
  const request = { systemPrompt: "S", user: "U", maxTokens: 10, timeoutMs: 10000 };

  it("returns the joined text without thinking", async () => {
    const fake = fakeModel();
    const pending = callModelOnce(fake, request);
    fake.calls[0].resolve({
      role: "assistant",
      stopReason: "stop",
      content: [
        { type: "thinking", thinking: "hmm" },
        { type: "text", text: " Hello " },
        { type: "text", text: "world" },
      ],
    });
    expect(await pending).toEqual({ ok: true, text: "Hello world", model: "test/model-1" });
  });

  it("reports a missing model or registry without a call", async () => {
    const fake = fakeModel();
    expect(await callModelOnce({ modelRegistry: fake.modelRegistry }, request)).toEqual({
      ok: false,
      failure: "no_model",
    });
    expect(await callModelOnce({ model: fake.model, modelRegistry: {} }, request)).toEqual({
      ok: false,
      failure: "no_model",
    });
    expect(fake.calls).toHaveLength(0);
  });

  it("times out on its own signal", async () => {
    const fake = fakeModel();
    const pending = callModelOnce(fake, { ...request, timeoutMs: 5 });
    const { options, resolve } = fake.calls[0];
    options.signal.addEventListener("abort", () => resolve(reply("", { stopReason: "aborted" })));
    expect(await pending).toEqual({ ok: false, failure: "timeout" });
  });

  it("stops when the caller aborts, even if the provider ignores the signal", async () => {
    const fake = fakeModel();
    const caller = new AbortController();
    const pending = callModelOnce(fake, { ...request, signal: caller.signal });
    caller.abort();
    expect(await pending).toEqual({ ok: false, failure: "aborted" });
    expect(fake.calls[0].options.signal.aborted).toBe(true);
  });
});
