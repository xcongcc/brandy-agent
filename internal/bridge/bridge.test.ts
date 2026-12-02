/// <reference types="bun" />
import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import loadExtension from "./bridge";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Handler = (event: any, ctx: any) => any;

type Entry = { type: "custom"; customType: string; data: unknown };

function loadBridge(overrides: Record<string, string> = {}) {
  const handlers = new Map<string, Handler>();
  const commands = new Map<string, Handler>();
  const activeTools: string[] = [];
  const entries: Entry[] = [];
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
  };
  const env = {
    BRANDY_AGENT_GUARD: "on",
    BRANDY_AGENT_PERMISSION_MODE: "smart",
    BRANDY_AGENT_WORKSPACE: "/tmp",
    BRANDY_AGENT_SETTINGS_PATH: "",
    BRANDY_AGENT_COMPANION_ID: "",
    BRANDY_AGENT_COMPANION_SESSION_ID: "",
    PI_CODING_AGENT_DIR: "/home/someone/.brandy-agent/agent",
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
  return { handlers, commands, activeTools, entries };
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
