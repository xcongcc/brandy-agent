/**
 * Frozen oracle: the approval policy of internal/bridge/bridge.ts at commit
 * 9fa6481, copied verbatim. Never edit this file. Only the no-regression
 * test imports it; see docs-dev/testing.md for the refresh procedure.
 */
import * as nodePath from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

/** Where a shell word can start: after a separator, a subshell, or a substitution. */
const WORD_START = String.raw`(?:^|[\s;&|(\x60]|\$\()`;

/**
 * `git push` that rewrites the remote: `--force`, `--force-with-lease`, a
 * short-option group containing `f`, or a `+` refspec such as `+main`.
 */
const FORCE_PUSH =
  /\bgit\s+push\b[^;&|\n]*?\s(?:--force(?:-with-lease)?(?:=[^\s;&|)\x60'"]*)?|-[A-Za-z]*f[A-Za-z]*|\+[^\s;&|)\x60'"]+)(?=[\s;&|)\x60'"]|$)/;

/**
 * Shell rules the Default mode asks about. The id becomes the risk code
 * `destructive:<id>`; several rules may share an id.
 */
const DANGEROUS_BASH = [
  { re: new RegExp(`${WORD_START}(sudo|doas|su)\\b`), id: "privilege" },
  // PowerShell elevation: `Start-Process … -Verb RunAs` and runas.exe.
  { re: /-Verb(?:\s+|:)['"]?RunAs\b|(^|\s)runas(\.exe)?\s/i, id: "privilege" },
  { re: /\brm\s+(-[^\s]*\s+)*-[^\s]*[rf]/, id: "recursive_removal" },
  {
    re: /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--|restore\s+--|push\s+.*(--force|-f))/,
    id: "destructive_git",
  },
  { re: FORCE_PUSH, id: "destructive_git" },
  { re: /\b(mkfs|shutdown|reboot|halt|poweroff)\b/, id: "system" },
  { re: /\bdd\s+if=/, id: "raw_disk_write" },
  { re: /\bchmod\s+-R|\bchown\s+-R/, id: "recursive_permission" },
  { re: /\b(curl|wget)\b[^|]*\|\s*(sh|bash|zsh)\b/, id: "remote_script" },
  // A shell running a download: `sh -c "$(curl …)"`, `bash <(curl …)`.
  {
    re: /\b(sh|bash|zsh|source)\b[^;&|]*?(\$\(|<\(|\x60)\s*(curl|wget)\b/,
    id: "remote_script",
  },
  // PowerShell download-and-run: `iex (irm …)` or `irm … | iex`.
  {
    re: /\b(iex|Invoke-Expression)\b[\s\S]*\b(iwr|irm|curl|wget|Invoke-WebRequest|Invoke-RestMethod|DownloadString)\b|\b(iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^|]*\|\s*(iex|Invoke-Expression)\b/i,
    id: "remote_script",
  },
  {
    re: /\b(npm|pnpm|yarn|bun)\s+(publish|install|add|remove)\b/,
    id: "package_change",
  },
  {
    re: /\b(pip|pip3)\s+install|\bbrew\s+install|\bcargo\s+install/,
    id: "package_install",
  },
  { re: /:\s*\(\s*\)\s*\{/, id: "fork_bomb" },
];

/** Shell rule ids that Auto never approves on its own. */
const FLOOR_OF_RULE: Record<string, FloorCode> = {
  privilege: "privilege",
  remote_script: "remote_script",
  system: "system",
  raw_disk_write: "system",
  fork_bomb: "fork_bomb",
};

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
const EDIT_TOOLS = new Set(["edit", "write", "multi_edit"]);
const SHELL_TOOLS = new Set(["bash", "powershell"]);

/** The path functions the policy uses; tests inject `path.win32`. */
export type PathApi = Pick<typeof nodePath, "isAbsolute" | "join" | "relative" | "resolve" | "sep">;

function within(path: PathApi, parent: string, child: string) {
  const rel = path.relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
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
function normalizeGlob(glob: string, windows: boolean) {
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
function globReachesDir(glob: string, dir: string, windows: boolean) {
  glob = normalizeGlob(glob, windows);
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
function sensitiveGlob(glob: string, windows: boolean) {
  glob = normalizeGlob(glob, windows);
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

function isMutatingBash(command: string) {
  if (!command.trim()) return false;
  return MUTATING_BASH.some((re) => re.test(command));
}

// Approval policy.
//
// One entry point classifies a tool call for every mode. `risks` are the
// reasons the Default mode asks; an empty list runs the call silently.
// `floor` lists the reasons Auto never leaves to the AI check. Every rule and
// every path token is checked, so a later match is never hidden by an
// earlier one.

/**
 * Why Default asks: `outside_workspace`, `sensitive_path`, `sensitive_glob`,
 * `agent_secret_search`, `credential_dir_search`, `outside_command`,
 * `sensitive_command`, `tool_may_modify`, or `destructive:<rule id>`.
 */
export type RiskCode = string;

/** Why Auto asks the user without consulting the AI check. */
export type FloorCode =
  | "privilege"
  | "remote_script"
  | "system"
  | "fork_bomb"
  | "force_push"
  | "credential"
  | "outside_write";

export type Classification = { risks: RiskCode[]; floor: FloorCode[] };

/**
 * Tokens of a shell command that name a path: anything with a separator,
 * a leading `.` or `~`, or a drive letter. Flags and URLs are skipped.
 */
function commandPaths(command: string, windows: boolean) {
  const out: string[] = [];
  // A word starts after whitespace, a separator, a redirection, a subshell,
  // or a backtick, so `cat<~/x` and `echo x>>/etc/hosts` yield their paths.
  for (const raw of command.match(/(?:^|[\s;|&()<>\x60])[^\s;|&()<>\x60]+/g) ?? []) {
    const token = raw.replace(/^[\s;|&()<>\x60]/, "").replace(/^['"]|['"]$/g, "");
    if (!token || token.startsWith("-") || token.includes("://")) continue;
    const path =
      token.includes("/") ||
      token.startsWith(".") ||
      token.startsWith("~") ||
      // Backslashes and drive letters are path syntax only on Windows; in a
      // POSIX shell `\n` or `x\.env` is an escape.
      (windows && (token.includes("\\") || /^[A-Za-z]:/.test(token)));
    if (path) out.push(token);
  }
  return out;
}

export function createPolicy(options: {
  workspace: string;
  /** pi's agent directory; `~` is expanded. */
  agentDir: string;
  home?: string;
  path?: PathApi;
  platform?: string;
}) {
  const path = options.path ?? nodePath;
  const home = options.home ?? homedir();
  const platform = options.platform ?? process.platform;
  const windows = platform === "win32";
  const { workspace } = options;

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
      .replace(/^\$\{HOME\}/, home)
      .replace(/^\$HOME/, home)
      .replace(windows ? /^~(?=$|[\\/])/ : /^~(?=$|\/)/, home);
  };

  const insideWorkspace = (p: string) =>
    within(path, workspace, path.resolve(workspace, expandPath(p)));

  // Only the credential files count; skills, prompts and packages in the
  // agent directory are read by pi as usual.
  // macOS and Windows file systems are case-insensitive by default.
  const foldCase = platform === "darwin" || windows;
  const pathKey = (p: string) => (foldCase ? p.toLowerCase() : p);
  const agentDir = pathKey(path.resolve(expandPath(options.agentDir)));
  const agentSecrets = AGENT_SECRET_FILES.map((name) => path.join(agentDir, name));
  const sensitiveDirs = SENSITIVE_HOME_DIRS.map((dir) => pathKey(path.join(home, dir)));

  const sensitivePath = (p: string) => {
    const full = pathKey(path.resolve(workspace, expandPath(p)));
    if (SENSITIVE.test(full) || agentSecrets.includes(full)) return true;
    return sensitiveDirs.some((dir) => within(path, dir, full));
  };

  // A grep whose search root is the agent directory or one of its parents
  // reaches the agent credential files unless its glob cannot match them.
  const agentSecretSearch = (root: string, glob: string) => {
    const full = pathKey(path.resolve(workspace, expandPath(root || ".")));
    if (!within(path, full, agentDir)) return false;
    glob = normalizeGlob(glob, windows);
    // An exclusion (`!…`) leaves every other file in the search.
    if (!glob || glob.startsWith("!")) return true;
    const re = globRegExp(lastGlobSegment(glob));
    return !re || AGENT_SECRET_FILES.some((name) => re.test(name));
  };

  // A grep rooted at a credential directory's parent reaches its files unless
  // the glob's directory part rules the directory out.
  const credentialDirSearch = (root: string, glob: string) => {
    const full = pathKey(path.resolve(workspace, expandPath(root || ".")));
    return sensitiveDirs.some((dir) => {
      if (!within(path, full, dir)) return false;
      const rel = path.relative(full, dir).split(path.sep).join("/");
      return !glob || globReachesDir(glob, rel, windows);
    });
  };

  const classify = (name: string, input: Record<string, unknown>): Classification => {
    const risks = new Set<RiskCode>();
    const floor = new Set<FloorCode>();
    const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
    const target = text("path");
    if (SHELL_TOOLS.has(name)) {
      const command = text("command");
      if (command.trim()) {
        for (const rule of DANGEROUS_BASH) {
          if (!rule.re.test(command)) continue;
          risks.add(`destructive:${rule.id}`);
          if (FLOOR_OF_RULE[rule.id]) floor.add(FLOOR_OF_RULE[rule.id]);
        }
        if (FORCE_PUSH.test(command)) floor.add("force_push");
        let outside = false;
        for (const token of commandPaths(command, windows)) {
          if (!insideWorkspace(token)) {
            risks.add("outside_command");
            outside = true;
          }
          if (sensitivePath(token)) {
            risks.add("sensitive_command");
            floor.add("credential");
          }
        }
        // Any PowerShell path outside the workspace counts: its cmdlets are
        // not covered by the POSIX write patterns.
        if (outside && (name === "powershell" || isMutatingBash(command))) {
          floor.add("outside_write");
        }
      }
    } else if (EDIT_TOOLS.has(name)) {
      if (target && !insideWorkspace(target)) {
        risks.add("outside_workspace");
        floor.add("outside_write");
      }
      if (target && sensitivePath(target)) {
        risks.add("sensitive_path");
        floor.add("credential");
      }
    } else if (READ_TOOLS.has(name)) {
      // Reads outside the workspace stay silent: pi loads skills and docs
      // from there. Only sensitive targets ask.
      if (target && sensitivePath(target)) risks.add("sensitive_path");
      if (name === "grep") {
        const glob = text("glob");
        if (glob && sensitiveGlob(glob, windows)) risks.add("sensitive_glob");
        if (agentSecretSearch(target, glob)) risks.add("agent_secret_search");
        if (credentialDirSearch(target, glob)) risks.add("credential_dir_search");
      }
      if (risks.size > 0) floor.add("credential");
    } else if (name !== "todo" && name !== "ask_user_question") {
      if (/delete|remove|write|edit|exec|deploy|publish|shell|bash/i.test(name)) {
        risks.add("tool_may_modify");
      }
      if (target && sensitivePath(target)) floor.add("credential");
    }
    return { risks: [...risks], floor: [...floor] };
  };

  return { classify };
}
