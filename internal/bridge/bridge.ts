/**
 * brandy's bridge into pi's RPC mode.
 *
 * Loaded with `-e` for every session. It only fills gaps in the RPC protocol:
 * session-tree navigation, companions, plan mode, and approvals. It never
 * registers a generic tool or command name that can collide with a user
 * extension. All commands are namespaced `brandy-agent-*`.
 *
 * Env:
 *   BRANDY_AGENT_GUARD                 on | off: built-in approvals (default off)
 *   BRANDY_AGENT_PERMISSION_MODE       smart | allow: mode when the session has none saved
 *   BRANDY_AGENT_WORKSPACE             absolute project directory
 *   BRANDY_AGENT_SETTINGS_PATH         absolute path to brandy settings.json
 *   BRANDY_AGENT_COMPANION_ID          initial companion for a new brandy session
 *   BRANDY_AGENT_COMPANION_SESSION_ID  pi session eligible for the initial companion
 *   PI_CODING_AGENT_DIR       pi agent directory (default ~/.pi/agent)
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const PLAN_STATUS = "brandy-agent:plan";
const GUARD_STATUS = "brandy-agent:guard";
/** Custom entry holding the session's permission mode. */
const MODE_KEY = "brandy-agent-permissions";
const MODES = new Set(["smart", "allow"]);
/**
 * Process-global record of the last session file and its mode. Fork and clone
 * replace the extension instance inside the same pi process, so the new
 * instance reads the mode of the session it came from here.
 */
const CARRY = Symbol.for("brandy-agent.permission-mode");
const COMPANION_KEY = "brandy-agent:companion";
const COMPANION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const READ_ONLY_TOOLS = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "todo",
  "ask_user_question",
  "bash",
  "powershell",
]);

const PLAN_INSTRUCTIONS = `Plan mode is active.

- Do not modify files, run mutating commands, or change repository state.
- Inspect the code with read/grep/find/ls and read-only shell commands.
- Produce a concrete implementation plan: files to change, the approach, risks, and verification steps.
- Stop after presenting the plan. The user will approve it before execution.`;

const DANGEROUS_BASH = [
  { re: /(^|\s)(sudo|doas|su)\b/, label: "privilege escalation" },
  { re: /\brm\s+(-[^\s]*\s+)*-[^\s]*[rf]/, label: "recursive file removal" },
  {
    re: /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--|restore\s+--|push\s+.*(--force|-f))/,
    label: "destructive git command",
  },
  { re: /\b(mkfs|shutdown|reboot|halt|poweroff)\b/, label: "system power or filesystem command" },
  { re: /\bdd\s+if=/, label: "raw disk write" },
  { re: /\bchmod\s+-R|\bchown\s+-R/, label: "recursive permission change" },
  { re: /\b(curl|wget)\b[^|]*\|\s*(sh|bash|zsh)\b/, label: "remote script execution" },
  {
    re: /\b(npm|pnpm|yarn|bun)\s+(publish|install|add|remove)\b/,
    label: "package installation or publish",
  },
  {
    re: /\b(pip|pip3)\s+install|\bbrew\s+install|\bcargo\s+install/,
    label: "package installation",
  },
  { re: /:\s*\(\s*\)\s*\{/, label: "shell fork bomb" },
];

const MUTATING_BASH = [
  ...DANGEROUS_BASH.map((rule) => rule.re),
  /(^|\s)(touch|mkdir|mv|cp|rm|ln|tee|truncate)\b/,
  /\bsed\s+-i\b/,
  /\bgit\s+(commit|merge|rebase|cherry-pick|apply|am|tag|checkout|switch|push|stash|add|rm|mv|branch\s+-[dD])\b/,
  /(^|[^>])>{1,2}\s*[^&\s|]+/,
];

// Either separator: Windows paths from resolve() use `\`.
const SENSITIVE =
  /(^|[\\/])(\.env(\..*)?|id_rsa|id_ed25519|\.npmrc|\.pypirc|credentials|secrets|auth\.json|\.git[\\/]config)$/i;

/** Home directories that hold keys and cloud credentials as a whole. */
const SENSITIVE_HOME_DIRS = [".ssh", ".aws", ".gnupg"];

/** File names a grep glob can aim at; each one matches SENSITIVE. */
const SENSITIVE_NAMES = [
  ".env",
  ".env.local",
  ".env.x",
  "id_rsa",
  "id_ed25519",
  ".npmrc",
  ".pypirc",
  "credentials",
  "secrets",
  "auth.json",
];

/** Ordinary file names; a glob that matches one of them is too broad to count as aimed. */
const ORDINARY_NAMES = ["a.ts", "a.json", "README.md"];

/** Files in pi's agent directory that hold provider keys or MCP tokens. */
const AGENT_SECRET_FILES = ["auth.json", "models.json", "mcp.json"];

const READ_TOOLS = new Set(["read", "grep", "find", "ls"]);

function within(parent: string, child: string) {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * Index of the `]` closing a character class opened at `start`, or -1. A `]`
 * right after `[`, `[!` or `[^` is a member, not the end.
 */
function classEnd(glob: string, start: number) {
  const negated = glob[start + 1] === "!" || glob[start + 1] === "^";
  const first = start + 1 + (negated ? 1 : 0);
  return glob.indexOf("]", first + 1);
}

/**
 * Converts a glob to a RegExp; `**` crosses directories and `{a,b}` becomes
 * an alternation. `tail` is appended as raw RegExp source.
 */
function globRegExp(glob: string, tail = "") {
  let out = "";
  let depth = 0;
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "\\" && i + 1 < glob.length) {
      out += glob[++i].replace(/[.*+?^$|()[\]{}\\/]/g, "\\$&");
    } else if (ch === "*" && glob[i + 1] === "*") {
      out += ".*";
      i++;
    } else if (ch === "*") out += "[^/]*";
    else if (ch === "?") out += "[^/]";
    else if (ch === "{") {
      depth++;
      out += "(?:";
    } else if (ch === "}" && depth > 0) {
      depth--;
      out += ")";
    } else if (ch === "," && depth > 0) out += "|";
    else if (ch === "[" && classEnd(glob, i) > 0) {
      const end = classEnd(glob, i);
      const body = glob
        .slice(i + 1, end)
        .replace(/^!/, "^")
        .replace(/[\\\]]/g, "\\$&");
      out += `[${body}]`;
      i = end;
    } else out += ch.replace(/[.+^$|()[\]{}\\]/g, "\\$&");
  }
  try {
    return new RegExp(`^${out}${")".repeat(depth)}${tail}$`, "i");
  } catch {
    return null;
  }
}

/**
 * Prepares a grep glob for matching like ripgrep, so every later step sees
 * real separators. On Windows `\` separates paths. Elsewhere `\x` escapes x:
 * `\/` is a separator, and other pairs such as `\\` stay escaped for
 * globRegExp. Character classes are copied unchanged.
 */
function normalizeGlob(glob: string) {
  const windows = process.platform === "win32";
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    const end = ch === "[" ? classEnd(glob, i) : -1;
    if (end > 0) {
      // A class keeps its characters: `[\.]` is a backslash or a dot.
      out += glob.slice(i, end + 1);
      i = end;
    } else if (ch !== "\\") out += ch;
    else if (windows) out += "/";
    else if (i + 1 < glob.length) {
      const next = glob[++i];
      out += next === "/" ? "/" : `\\${next}`;
    } else out += ch;
  }
  return out;
}

/** Drops escapes from a glob without wildcards, leaving the literal path. */
function unescapeGlob(glob: string) {
  return glob.replace(/\\(.)/g, "$1");
}

/** True when a glob has a wildcard, brace, or class that is not escaped. */
function hasGlobSyntax(glob: string) {
  return /(^|[^\\])(\\\\)*[*?[{]/.test(glob);
}

/** Index of the last `/` in a glob outside `{…}`, or -1. */
function lastGlobSlash(glob: string) {
  let depth = 0;
  let cut = -1;
  for (let i = 0; i < glob.length; i++) {
    if (glob[i] === "\\") i++;
    else if (glob[i] === "[" && classEnd(glob, i) > 0) i = classEnd(glob, i);
    else if (glob[i] === "{") depth++;
    else if (glob[i] === "}" && depth > 0) depth--;
    else if (glob[i] === "/" && depth === 0) cut = i;
  }
  return cut;
}

/** The last path segment of a glob, ignoring `/` inside `{…}`. */
function lastGlobSegment(glob: string) {
  return glob.slice(lastGlobSlash(glob) + 1);
}

/**
 * True when a grep glob can select files in `dir`, given as a `/`-separated
 * path relative to the search root. A glob without a directory part matches
 * file names at any depth, and an exclusion (`!…`) keeps every other file.
 */
function globReachesDir(glob: string, dir: string) {
  glob = normalizeGlob(glob);
  if (glob.startsWith("!")) return true;
  const bare = glob.replace(/^(\.\/)+/, "").replace(/^\/+/, "");
  const cut = lastGlobSlash(bare);
  if (cut < 0) return true;
  const re = globRegExp(bare.slice(0, cut), "(?:/.*)?");
  return !re || re.test(dir);
}

/**
 * True when a grep glob aims at sensitive files. A literal last segment is
 * tested like a path, for example `.env.production`. A pattern counts when it
 * matches a sensitive file name and no ordinary one, for example `.env*`,
 * `*.env`, `id_*` or `*id_rsa`. Broad globs such as `*.json` and `*`, and
 * exclusions (`!…`), do not count. ripgrep globs override ignore files, so
 * such a glob can reach a git-ignored `.env`.
 */
function sensitiveGlob(glob: string) {
  glob = normalizeGlob(glob);
  if (glob.startsWith("!")) return false;
  const segment = lastGlobSegment(glob);
  if (!hasGlobSyntax(segment)) return SENSITIVE.test(unescapeGlob(segment));
  const re = globRegExp(segment);
  return (
    !!re &&
    SENSITIVE_NAMES.some((name) => re.test(name)) &&
    !ORDINARY_NAMES.some((name) => re.test(name))
  );
}

function readCompanionPrompt(path: string, id: string | undefined): string | undefined {
  if (!id || !isAbsolute(path)) return;
  try {
    const settings = JSON.parse(readFileSync(path, "utf8")) as {
      companions?: ({ id?: unknown; prompt?: unknown } | null)[];
    };
    if (!Array.isArray(settings?.companions)) return;
    const prompt = settings.companions.find((entry) => entry?.id === id)?.prompt;
    if (
      typeof prompt === "string" &&
      !/^\p{White_Space}*$/u.test(prompt) &&
      Array.from(prompt).length <= 16000
    ) {
      return prompt;
    }
  } catch {
    // A deleted or unreadable settings file must not block an existing chat.
  }
}

export default function (pi: ExtensionAPI) {
  const gate = process.env.BRANDY_AGENT_GUARD === "on";
  const envMode = process.env.BRANDY_AGENT_PERMISSION_MODE || "";
  const defaultMode = MODES.has(envMode) ? envMode : "smart";
  let mode = defaultMode;
  // False until the session file holds a mode entry.
  let modeSaved = false;
  const workspace = process.env.BRANDY_AGENT_WORKSPACE || process.cwd();
  const settingsPath = process.env.BRANDY_AGENT_SETTINGS_PATH || "";
  const initialCompanion = process.env.BRANDY_AGENT_COMPANION_ID || "";
  const initialSession = process.env.BRANDY_AGENT_COMPANION_SESSION_ID;
  let companion: string | undefined;
  let reportedCompanion: string | undefined;
  let runPrompt: string | undefined;
  let plan = false;
  let savedTools: string[] | null = null;
  const grants = new Set<string>();

  const grantKey = (toolName: string, input: Record<string, unknown>) => {
    const command = typeof input.command === "string" ? input.command : "";
    const path = typeof input.path === "string" ? input.path : "";
    const glob = typeof input.glob === "string" ? input.glob : "";
    const target = command || (glob ? `${path}\u0000${glob}` : path);
    return `${toolName}\u0000${target || JSON.stringify(input)}`;
  };

  // Normalize like pi's tools: a leading `@` is dropped and `file://` URLs
  // become paths before `~` and `$HOME` are expanded.
  const expandPath = (p: string) => {
    const bare = p.startsWith("@") ? p.slice(1) : p;
    if (bare.startsWith("file://")) {
      try {
        return fileURLToPath(bare);
      } catch {
        return bare;
      }
    }
    return bare
      .replace(/^\$\{HOME\}/, homedir())
      .replace(/^\$HOME/, homedir())
      .replace(/^~(?=$|\/)/, homedir());
  };

  const insideWorkspace = (p: string) => within(workspace, resolve(workspace, expandPath(p)));

  // Only the credential files count; skills, prompts and packages in the
  // agent directory are read by pi as usual.
  // macOS and Windows file systems are case-insensitive by default.
  const foldCase = process.platform === "darwin" || process.platform === "win32";
  const pathKey = (p: string) => (foldCase ? p.toLowerCase() : p);
  const agentDir = pathKey(resolve(expandPath(process.env.PI_CODING_AGENT_DIR || "~/.pi/agent")));
  const agentSecrets = AGENT_SECRET_FILES.map((name) => join(agentDir, name));
  const sensitiveDirs = SENSITIVE_HOME_DIRS.map((dir) => pathKey(join(homedir(), dir)));

  const sensitivePath = (p: string) => {
    const full = pathKey(resolve(workspace, expandPath(p)));
    if (SENSITIVE.test(full) || agentSecrets.includes(full)) return true;
    return sensitiveDirs.some((dir) => within(dir, full));
  };

  // A grep whose search root is the agent directory or one of its parents
  // reaches the agent credential files unless its glob cannot match them.
  const agentSecretSearch = (path: string, glob: string) => {
    const root = pathKey(resolve(workspace, expandPath(path || ".")));
    if (!within(root, agentDir)) return false;
    glob = normalizeGlob(glob);
    // An exclusion (`!…`) leaves every other file in the search.
    if (!glob || glob.startsWith("!")) return true;
    const re = globRegExp(lastGlobSegment(glob));
    return !re || AGENT_SECRET_FILES.some((name) => re.test(name));
  };

  // A grep rooted at a credential directory's parent reaches its files unless
  // the glob's directory part rules the directory out.
  const credentialDirSearch = (path: string, glob: string) => {
    const root = pathKey(resolve(workspace, expandPath(path || ".")));
    return sensitiveDirs.some((dir) => {
      if (!within(root, dir)) return false;
      return !glob || globReachesDir(glob, relative(root, dir).split(sep).join("/"));
    });
  };

  const pathRisk = (p: string) => {
    if (!p) return null;
    if (!insideWorkspace(p)) return "path is outside the workspace";
    if (sensitivePath(p)) return "path looks sensitive (credentials or secrets)";
    return null;
  };

  // Reads outside the workspace stay silent: pi loads skills and docs from
  // there. Only sensitive targets ask.
  const readRisk = (name: string, input: Record<string, unknown>) => {
    const path = typeof input.path === "string" ? input.path : "";
    if (path && sensitivePath(path)) return "path looks sensitive (credentials or secrets)";
    if (name !== "grep") return null;
    const glob = typeof input.glob === "string" ? input.glob : "";
    if (glob && sensitiveGlob(glob)) return "search glob targets sensitive files";
    if (agentSecretSearch(path, glob)) return "search may reach sensitive pi credential files";
    if (credentialDirSearch(path, glob)) return "search may reach sensitive credential directories";
    return null;
  };

  const bashRisk = (command: string) => {
    if (!command.trim()) return null;
    for (const rule of DANGEROUS_BASH) {
      if (rule.re.test(command)) return `destructive shell command: ${rule.label}`;
    }
    for (const raw of command.match(/(?:^|\s)([^\s;|&()<>]+)/g) ?? []) {
      const token = raw.trim().replace(/^['"]|['"]$/g, "");
      if (!token || token.startsWith("-") || token.includes("://")) continue;
      if (!token.includes("/") && !token.startsWith(".") && !token.startsWith("~")) continue;
      if (!insideWorkspace(token)) return `command reaches outside the workspace: ${token}`;
      if (sensitivePath(token)) {
        return `command touches a sensitive file: ${token}`;
      }
    }
    return null;
  };

  const isMutatingBash = (command: string) => {
    if (!command.trim()) return false;
    return MUTATING_BASH.some((re) => re.test(command));
  };

  const setPlan = (on: boolean, ctx: any, notify = true) => {
    if (on === plan) {
      ctx.ui.setStatus(PLAN_STATUS, on ? "plan" : undefined);
      return;
    }
    if (on) {
      savedTools = pi.getActiveTools() ?? [];
      const next = savedTools.filter((name) => READ_ONLY_TOOLS.has(name));
      pi.setActiveTools(next);
      plan = true;
      ctx.ui.setStatus(PLAN_STATUS, "plan");
      if (notify) ctx.ui.notify("Plan mode on. Mutating tools are blocked.", "info");
    } else {
      if (savedTools) pi.setActiveTools(savedTools);
      savedTools = null;
      plan = false;
      ctx.ui.setStatus(PLAN_STATUS, undefined);
      if (notify) ctx.ui.notify("Plan mode off.", "info");
    }
    pi.appendEntry("brandy-agent-plan", { plan });
  };

  const carry = globalThis as { [CARRY]?: { file?: string; mode: string } };

  const publishMode = (ctx: any) => {
    carry[CARRY] = { file: ctx.sessionManager?.getSessionFile?.(), mode };
    ctx.ui.setStatus(GUARD_STATUS, gate ? mode : undefined);
  };

  pi.registerCommand("brandy-agent-navigate", {
    description: "Internal: move within the session tree (used by brandy)",
    handler: async (args: string, ctx: any) => {
      const [targetId, mode] = args.trim().split(/\s+/);
      if (!targetId) {
        ctx.ui.notify("brandy-agent-navigate: missing entry id", "error");
        return;
      }
      await ctx.waitForIdle?.();
      const result = await ctx.navigateTree(targetId, { summarize: mode === "summarize" });
      if (result?.cancelled) ctx.ui.notify("Tree navigation was cancelled", "warning");
    },
  });

  pi.registerCommand("brandy-agent-plan", {
    description: "Turn read-only plan mode on or off (used by brandy)",
    handler: async (args: string, ctx: any) => {
      const next = args.trim().toLowerCase();
      await ctx.waitForIdle?.();
      if (next === "on") setPlan(true, ctx);
      else if (next === "off") setPlan(false, ctx);
      else ctx.ui.notify("Usage: /brandy-agent-plan on|off", "error");
    },
  });

  // Runs immediately, even during a run, so the next tool call of the
  // current turn already uses the new mode. Invalid values and a closed gate
  // change nothing.
  pi.registerCommand(MODE_KEY, {
    description: "Set this session's permission mode (used by brandy)",
    handler: async (args: string, ctx: any) => {
      const next = args.trim();
      if (gate && MODES.has(next)) {
        mode = next;
        pi.appendEntry(MODE_KEY, { mode });
        modeSaved = true;
      }
      publishMode(ctx);
    },
  });

  pi.on("session_start", (event: any, ctx: any) => {
    runPrompt = undefined;
    const manager = ctx.sessionManager;
    // The mode belongs to the whole session, not to a branch: tree navigation
    // keeps it. A fork or clone continues with the mode of its source.
    const saved = manager
      .getEntries()
      .findLast((item: any) => item.type === "custom" && item.customType === MODE_KEY);
    const carried = carry[CARRY];
    if (
      event.reason === "fork" &&
      carried &&
      event.previousSessionFile &&
      carried.file === event.previousSessionFile &&
      MODES.has(carried.mode)
    ) {
      mode = carried.mode;
      pi.appendEntry(MODE_KEY, { mode });
      modeSaved = true;
    } else if (MODES.has(saved?.data?.mode)) {
      mode = saved.data.mode;
      modeSaved = true;
    } else {
      mode = defaultMode;
      modeSaved = false;
    }
    publishMode(ctx);
    const entry = manager
      .getEntries()
      .findLast((item: any) => item.type === "custom" && item.customType === COMPANION_KEY);
    const id = entry?.data?.id;
    companion = typeof id === "string" && COMPANION_ID.test(id) ? id : undefined;
    // Replacing the session creates a new extension instance with the same env.
    // Seed only the exact initial pi session, never the replacement's history.
    if (
      !entry &&
      event.reason === "startup" &&
      initialSession &&
      manager.getSessionId() === initialSession &&
      COMPANION_ID.test(initialCompanion)
    ) {
      pi.appendEntry(COMPANION_KEY, { id: initialCompanion });
      companion = initialCompanion;
    }
    reportedCompanion = readCompanionPrompt(settingsPath, companion) ? companion : undefined;
    ctx.ui.setStatus(COMPANION_KEY, reportedCompanion);
    const entries = ctx.sessionManager?.getBranch?.() ?? [];
    const last = [...entries]
      .reverse()
      .find((entry: any) => entry?.type === "custom" && entry?.customType === "brandy-agent-plan");
    if (last?.data?.plan) setPlan(true, ctx, false);
  });

  pi.on("session_tree", (_event: any, ctx: any) => {
    publishMode(ctx);
  });

  pi.on("before_agent_start", (event: any, ctx: any) => {
    // Saved with the first prompt rather than on open, so opening a session
    // does not touch its file.
    if (!modeSaved) {
      pi.appendEntry(MODE_KEY, { mode });
      modeSaved = true;
    }
    const prompt = readCompanionPrompt(settingsPath, companion);
    runPrompt = prompt
      ? `<brandy-agent-companion>\n${prompt}\n</brandy-agent-companion>`
      : undefined;
    const activeCompanion = runPrompt ? companion : undefined;
    if (activeCompanion !== reportedCompanion) {
      reportedCompanion = activeCompanion;
      ctx.ui.setStatus(COMPANION_KEY, activeCompanion);
    }
    if (!plan) return;
    const options = event.systemPromptOptions;
    if (options?.sections && typeof options.sections === "object") {
      options.sections = { ...options.sections, "brandy-agent-plan": PLAN_INSTRUCTIONS };
      return;
    }
    return {
      systemPrompt: `${event.systemPrompt}\n\n<brandy-agent-plan>\n${PLAN_INSTRUCTIONS}\n</brandy-agent-plan>`,
    };
  });

  pi.on("context_with_system", (event: any) => {
    if (!runPrompt) return;
    const [head, ...rest] = event.messages;
    if (head?.role !== "system") return;
    // Only decorate the request; changing before_agent_start.sections would
    // persist the prompt, and forcing a string would discard later sections.
    return {
      messages: [
        { ...head, sections: { ...head.sections, "brandy-agent-companion": runPrompt } },
        ...rest,
      ],
    };
  });

  pi.on("agent_settled", () => {
    runPrompt = undefined;
  });

  pi.on("tool_call", async (event: any, ctx: any) => {
    const name = String(event.toolName ?? "");
    const input = (event.input ?? {}) as Record<string, unknown>;
    if (name === "bash" || name === "powershell") {
      const command = typeof input.command === "string" ? input.command : "";
      if (plan && isMutatingBash(command)) {
        return {
          block: true,
          reason:
            "Plan mode: mutating shell commands are blocked. Present a plan or turn plan mode off.",
        };
      }
    } else if (plan && (name === "edit" || name === "write" || name === "multi_edit")) {
      return {
        block: true,
        reason: "Plan mode: file edits are blocked. Present a plan or turn plan mode off.",
      };
    }

    if (!gate || mode === "allow") return;
    const key = grantKey(name, input);
    if (grants.has(key)) return;

    let reason: string | null = null;
    if (name === "bash" || name === "powershell") {
      reason = bashRisk(typeof input.command === "string" ? input.command : "");
    } else if (name === "edit" || name === "write" || name === "multi_edit") {
      reason = pathRisk(typeof input.path === "string" ? input.path : "");
    } else if (READ_TOOLS.has(name)) {
      reason = readRisk(name, input);
    } else if (!["todo", "ask_user_question"].includes(name)) {
      if (/delete|remove|write|edit|exec|deploy|publish|shell|bash/i.test(name)) {
        reason = "tool may modify the environment";
      }
    }
    if (!reason) return;

    if (!ctx.hasUI) {
      return { block: true, reason: `Approval required (${reason}), but no UI is available.` };
    }
    const command = typeof input.command === "string" ? input.command : "";
    const path = typeof input.path === "string" ? input.path : "";
    const glob = typeof input.glob === "string" ? input.glob : "";
    const detail = [
      command && `$ ${command}`,
      path && `path: ${path}`,
      glob && `glob: ${glob}`,
      `risk: ${reason}`,
    ]
      .filter(Boolean)
      .join("\n");
    const title = [`Allow ${name}?`, detail].filter(Boolean).join("\n\n");
    const choice = await ctx.ui.select(title, ["Allow once", "Allow for this session", "Deny"]);
    if (choice === "Allow once") return;
    if (choice === "Allow for this session") {
      grants.add(key);
      return;
    }
    return { block: true, reason: "Denied by the user." };
  });
}
