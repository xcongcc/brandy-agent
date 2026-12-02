/**
 * Frozen oracle: the approval policy of internal/bridge/bridge.ts at commit
 * cfa4034, copied verbatim. Never edit this file. Only the no-regression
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

// Shell words.
//
// The rules above read the raw command text. The parser below splits a
// command into simple commands and words, so the policy can add what those
// regexes miss (`\sudo ls`, `git -C . push -f`, `curl … | python3`) and can
// show that a regex hit is only text (a commit message, an echo or grep
// argument). It never replaces the regexes: it adds risks, and removes a
// regex hit only with one of the evidence kinds in `createPolicy`. Static
// analysis has limits: variables, aliases, functions, and `GIT_*` overrides
// are not resolved.

type Dialect = "posix" | "powershell" | "cmd";

type Word = {
  /** The value without quotes; substitutions contribute nothing. */
  text: string;
  /** `text` up to the first unquoted expansion or substitution. */
  name: string;
  /** The literal prefix before any quote, escape, or expansion. */
  plain: string;
  /** Contained `'…'` or `"…"` quoting (a backslash escape does not count). */
  quoted: boolean;
  /** Contains a `$` expansion or a substitution. */
  expand: boolean;
  /** Commands of the word's substitutions: `cmds[subFrom..subTo)`. */
  subFrom: number;
  subTo: number;
  redirect: boolean;
  /** Offsets in the raw command; meaningful only for top-level commands. */
  start: number;
  end: number;
};

type Walk = {
  /** Indexes of the words that name commands: wrappers and the command. */
  cands: number[];
  /** An unknown wrapper option or `case`/`function`/`coproc`/`select`: every later word counts. */
  open: boolean;
  /** The first word after assignments is the command itself. */
  simple: boolean;
};

type Cmd = {
  dialect: Dialect;
  /** All words; redirect targets are marked. */
  words: Word[];
  /** Words without redirect targets; `walk` indexes into it. */
  args: Word[];
  walk: Walk;
  /** Pipeline stage, 0 for the first. */
  stage: number;
  /** Last stage of its pipeline. */
  last: boolean;
  redirected: boolean;
  /** Raw text outside `(…)`, substitutions, here-docs, and re-read strings. */
  top: boolean;
};

type Analysis = {
  cmds: Cmd[];
  /** False after an unterminated quote or substitution, a here-doc, a line continuation, `case`, a stray `)`, or a depth cap. */
  complete: boolean;
};

/** Nesting cap for `(…)` and substitutions. */
const MAX_NEST = 64;
/** Cap for re-reading quoted words, `-c` strings, here-docs, and `eval` as commands. */
const MAX_REREAD = 8;

const PRIVILEGE_NAMES = new Set(["sudo", "doas", "su", "pkexec", "run0", "runas", "gsudo"]);
const SHELL_NAMES = /^(sh|bash|zsh|dash|ksh|fish)$/;
const INTERPRETER_NAMES =
  /^(sh|bash|zsh|dash|ksh|fish|python[0-9.]*|node|deno|perl|ruby|php|pwsh|powershell)$/;
const DOWNLOADER_NAMES = /^(curl|wget)$/;

const RESERVED = new Set([
  "{",
  "}",
  "!",
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "do",
  "done",
  "while",
  "until",
  "in",
  "esac",
]);
const OPENERS = new Set(["function", "coproc", "select", "case"]);

type WrapperSpec = {
  /** Short flag letters without a value, and letters that take one. */
  flags?: string;
  values?: string;
  longFlags?: string[];
  longValues?: string[];
  /** `nice -10`. */
  numeric?: boolean;
  /** `env NAME=value`. */
  assignments?: boolean;
  /** Positional words before the command: `timeout 5`. */
  positional?: number;
};

const WRAPPERS: Record<string, WrapperSpec> = {
  env: {
    flags: "i0v",
    values: "uCS",
    longFlags: ["--ignore-environment", "--null", "--debug"],
    longValues: ["--unset", "--chdir", "--split-string"],
    assignments: true,
  },
  command: { flags: "pvV" },
  builtin: {},
  exec: { flags: "cl", values: "a" },
  nohup: {},
  time: {
    flags: "pavq",
    values: "fo",
    longFlags: ["--portability", "--append", "--verbose", "--quiet"],
    longValues: ["--format", "--output"],
  },
  nice: { values: "n", longValues: ["--adjustment"], numeric: true },
  timeout: {
    flags: "v",
    values: "sk",
    longFlags: ["--preserve-status", "--foreground", "--verbose"],
    longValues: ["--signal", "--kill-after"],
    positional: 1,
  },
  stdbuf: { values: "ioe", longValues: ["--input", "--output", "--error"] },
  xargs: {
    flags: "0rtpx",
    values: "ILnPsdEa",
    longFlags: ["--null", "--no-run-if-empty", "--verbose", "--interactive", "--exit"],
    longValues: [
      "--max-args",
      "--max-procs",
      "--max-lines",
      "--max-chars",
      "--delimiter",
      "--arg-file",
      "--replace",
      "--eof",
    ],
  },
  sudo: {
    flags: "AbEHnPSiskKlveBN",
    values: "ugUChprtDRT",
    longFlags: [
      "--askpass",
      "--background",
      "--preserve-env",
      "--set-home",
      "--login",
      "--non-interactive",
      "--preserve-groups",
      "--shell",
      "--stdin",
      "--reset-timestamp",
      "--remove-timestamp",
      "--list",
      "--validate",
      "--edit",
    ],
    longValues: [
      "--user",
      "--group",
      "--other-user",
      "--close-from",
      "--host",
      "--prompt",
      "--role",
      "--type",
      "--chdir",
      "--chroot",
      "--command-timeout",
    ],
  },
  doas: { flags: "nsL", values: "uC" },
  pkexec: { longFlags: ["--disable-internal-agent", "--keep-cwd"], longValues: ["--user"] },
  run0: {
    values: "uDg",
    longFlags: ["--no-ask-password"],
    longValues: [
      "--user",
      "--group",
      "--chdir",
      "--setenv",
      "--unit",
      "--property",
      "--description",
      "--slice",
      "--nice",
      "--machine",
      "--background",
    ],
  },
};

/** The command name of a word: last path segment; on Windows lower-case without `.exe`. */
function base(word: Word, dialect: Dialect) {
  const name = word.name;
  const cut = Math.max(name.lastIndexOf("/"), dialect === "posix" ? -1 : name.lastIndexOf("\\"));
  const tail = name.slice(cut + 1);
  return dialect === "posix" ? tail : tail.toLowerCase().replace(/\.exe$/, "");
}

/**
 * Finds the words that name commands. Assignments, reserved words, and
 * wrappers such as `sudo -u bob` or `timeout -s KILL 5` are skipped; a
 * wrapper option the table does not know makes every later word a candidate.
 * `splits` collects `env -S` strings, which run as commands.
 */
function walk(words: Word[], dialect: Dialect, splits: string[]): Walk {
  const cands: number[] = [];
  let simple = true;
  let k = 0;
  const openFrom = (from: number): Walk => {
    for (let i = from; i < words.length; i++) cands.push(i);
    return { cands, open: true, simple: false };
  };
  while (k < words.length) {
    const word = words[k];
    if (dialect === "posix" && /^[A-Za-z_]\w*(\[[^\]]*\])?\+?=/.test(word.plain)) {
      k++;
      continue;
    }
    const literal = !word.quoted && !word.expand;
    if (
      (dialect === "posix" && literal && RESERVED.has(word.text)) ||
      (dialect === "powershell" && literal && word.text === "&")
    ) {
      simple = false;
      k++;
      continue;
    }
    if (dialect === "posix" && literal && OPENERS.has(word.text)) return openFrom(k + 1);
    cands.push(k);
    const name = base(word, dialect);
    const spec = Object.hasOwn(WRAPPERS, name) ? WRAPPERS[name] : undefined;
    if (!spec) break;
    simple = false;
    k++;
    while (k < words.length) {
      const text = words[k].text;
      if (text === "--") {
        k++;
        break;
      }
      if (spec.numeric && /^-\d+$/.test(text)) {
        k++;
      } else if (text.startsWith("--")) {
        const eq = text.indexOf("=");
        const opt = eq < 0 ? text : text.slice(0, eq);
        if (spec.longValues?.includes(opt)) {
          const value = eq < 0 ? (words[k + 1]?.text ?? "") : text.slice(eq + 1);
          if (opt === "--split-string") splits.push(value);
          k += eq < 0 ? 2 : 1;
        } else if (spec.longFlags?.includes(opt)) k++;
        else return openFrom(k);
      } else if (text.length > 1 && text.startsWith("-")) {
        let next = 1;
        for (let j = 1; j < text.length; j++) {
          const letter = text[j];
          if (spec.flags?.includes(letter)) continue;
          if (!spec.values?.includes(letter)) return openFrom(k);
          const rest = text.slice(j + 1);
          const value = rest || (words[k + 1]?.text ?? "");
          if (!rest) next = 2;
          if (name === "env" && letter === "S") splits.push(value);
          break;
        }
        k += next;
      } else if (text === "-" && name === "env") k++;
      else break;
    }
    if (spec.assignments) while (k < words.length && /^[A-Za-z_]\w*=/.test(words[k].text)) k++;
    k += spec.positional ?? 0;
  }
  return { cands, open: false, simple: simple && cands.length === 1 };
}

const GIT_GLOBAL_VALUES = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
  "--super-prefix",
  "--attr-source",
  "--list-cmds",
]);
const GIT_GLOBAL_FLAGS = new Set([
  "-p",
  "--paginate",
  "-P",
  "--no-pager",
  "--bare",
  "--no-replace-objects",
  "--no-lazy-fetch",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "--no-optional-locks",
  "--no-advice",
]);
/** git's own subcommands; anything else may be an alias. */
const GIT_BUILTINS = new Set(
  (
    "add am apply archive bisect blame branch bundle cat-file checkout cherry cherry-pick clean " +
    "clone commit config describe diff fetch format-patch gc grep init log ls-files ls-remote " +
    "ls-tree merge merge-base mv notes pull push rebase reflog remote reset restore revert " +
    "rev-list rev-parse rm shortlog show show-ref stash status submodule switch tag worktree"
  ).split(" "),
);
const GIT_MUTATING = new Set(
  (
    "commit merge rebase cherry-pick apply am tag checkout switch push stash add rm mv reset " +
    "clean restore revert pull"
  ).split(" "),
);
const PUSH_LONG = new Set([
  "--set-upstream",
  "--verbose",
  "--quiet",
  "--dry-run",
  "--tags",
  "--follow-tags",
  "--no-follow-tags",
  "--all",
  "--branches",
  "--atomic",
  "--no-atomic",
  "--porcelain",
  "--progress",
  "--no-progress",
  "--no-verify",
  "--verify",
  "--signed",
  "--no-signed",
  "--recurse-submodules",
  "--no-recurse-submodules",
  "--ipv4",
  "--ipv6",
  "--force-if-includes",
  "--no-force-if-includes",
  "--no-force-with-lease",
  "--thin",
  "--no-thin",
]);
const PUSH_DENIED = ["--receive-pack", "--exec", "--push-option"];
// Exact on purpose: git takes a unique prefix of a long option, so an
// abbreviation (`--det`) is unknown here and asks.
const CHECKOUT_LONG = new Set([
  "--track",
  "--no-track",
  "--detach",
  "--quiet",
  "--progress",
  "--no-progress",
  "--guess",
  "--no-guess",
  "--recurse-submodules",
  "--no-recurse-submodules",
]);
const RESTORE_LONG = new Set(["--quiet", "--progress", "--no-progress", "--ignore-unmerged"]);
/** `git switch` long options that never discard work; the first three take a value. */
const SWITCH_VALUES = new Set(["--create", "--force-create", "--orphan"]);
const SWITCH_LONG = new Set([
  ...SWITCH_VALUES,
  "--detach",
  "--guess",
  "--no-guess",
  "--track",
  "--no-track",
  "--quiet",
  "--progress",
  "--no-progress",
  "--recurse-submodules",
  "--no-recurse-submodules",
  "--ignore-other-worktrees",
]);

/**
 * True when `opt` names the long option `full` the way git reads it: a git
 * subcommand accepts any unique prefix (`--har` is `--hard`). Denylists match
 * by prefix, so an ambiguous prefix, which git rejects, also asks; allowlists
 * stay exact, so an abbreviation of an allowed option is unknown and asks.
 */
const abbrev = (opt: string, full: string) => opt.length > 2 && full.startsWith(opt);
const longName = (text: string) => text.split("=")[0];

type GitVerdict = {
  sub: string;
  /** Rewrites the remote: Auto's `force_push` floor. */
  force: boolean;
  /** Discards work or deletes remote refs. */
  destructive: boolean;
  mutating: boolean;
  /** `-c`, `--config-env`, `--exec-path`, or a subcommand that may be an alias. */
  redirected: boolean;
  /** Every option is known for a `push`, `checkout`, or `restore` that is not destructive. */
  harmless: boolean;
};

/** Reads `git [global options] <subcommand> …` starting at word `at`. */
function gitVerdict(words: Word[], at: number): GitVerdict {
  let k = at + 1;
  let redirected = false;
  let known = true;
  while (k < words.length && words[k].text.startsWith("-")) {
    const text = words[k].text;
    const eq = text.indexOf("=");
    const opt = eq < 0 ? text : text.slice(0, eq);
    if (opt === "-c" || opt === "--config-env" || opt === "--exec-path") redirected = true;
    if (GIT_GLOBAL_VALUES.has(opt)) k += eq < 0 ? 2 : 1;
    else {
      if (!GIT_GLOBAL_FLAGS.has(opt) && opt !== "--exec-path") known = false;
      k++;
    }
  }
  const sub = words[k]?.text ?? "";
  if (sub && !GIT_BUILTINS.has(sub)) redirected = true;
  const args = words.slice(k + 1).map((word) => word.text);
  let force = false;
  let destructive = false;
  let unknown = !known;
  const shortGroup = (text: string) => /^-[A-Za-z]/.test(text);
  if (sub === "push") {
    for (let j = 0; j < args.length; j++) {
      const text = args[j];
      if (text.startsWith("--")) {
        const eq = text.indexOf("=");
        const opt = eq < 0 ? text : text.slice(0, eq);
        if (["--force", "--force-with-lease", "--mirror"].some((full) => abbrev(opt, full))) {
          force = true;
        } else if (abbrev(opt, "--delete") || abbrev(opt, "--prune")) destructive = true;
        else if (PUSH_DENIED.some((full) => abbrev(opt, full))) {
          unknown = true;
          if (eq < 0) j++;
        } else if (opt === "--repo") {
          if (eq < 0) j++;
        } else if (!PUSH_LONG.has(opt)) unknown = true;
      } else if (shortGroup(text)) {
        for (let i = 1; i < text.length; i++) {
          const letter = text[i];
          if (letter === "f") force = true;
          else if (letter === "d") destructive = true;
          else if (letter === "o") {
            unknown = true;
            if (i === text.length - 1) j++;
            break;
          } else if (!"uvqn46".includes(letter)) unknown = true;
        }
      } else if (text.startsWith("+")) force = true;
      else if (text.startsWith(":")) destructive = true;
    }
  } else if (sub === "checkout") {
    // Without a branch option `git checkout <opts> <x>` overwrites the path
    // `x` when no ref of that name exists. The policy cannot see refs or
    // files, so any positional argument without a branch option asks; only
    // `-` and `@{-N}` (the previous branch) are never paths.
    let branch = false;
    let positional = 0;
    for (let j = 0; j < args.length; j++) {
      const text = args[j];
      if (text === "--") destructive = true;
      else if (text.startsWith("--")) {
        const opt = text.split("=")[0];
        if (opt === "--track" || opt === "--detach") branch = true;
        if (opt === "--orphan") {
          branch = true;
          if (!text.includes("=")) j++;
        } else if (!CHECKOUT_LONG.has(opt)) destructive = true;
      } else if (shortGroup(text)) {
        for (let i = 1; i < text.length; i++) {
          const letter = text[i];
          if (letter === "b" || letter === "B") {
            branch = true;
            if (i === text.length - 1) j++;
            break;
          }
          if (letter === "t") branch = true;
          else if (letter !== "q") destructive = true;
        }
      } else if (!text.startsWith("-") && !/^@\{-\d+\}$/.test(text)) positional++;
    }
    if (!branch && positional > 0) destructive = true;
    if (!branch) unknown = true;
  } else if (sub === "switch") {
    // `-f`, `--discard-changes`, `--merge`, `--conflict`, and every option or
    // abbreviation not in `SWITCH_LONG` may discard or merge local changes.
    for (let j = 0; j < args.length; j++) {
      const text = args[j];
      if (text.startsWith("--")) {
        const opt = longName(text);
        if (!SWITCH_LONG.has(opt)) destructive = true;
        else if (SWITCH_VALUES.has(opt) && !text.includes("=")) j++;
      } else if (shortGroup(text)) {
        for (let i = 1; i < text.length; i++) {
          const letter = text[i];
          if (letter === "c" || letter === "C") {
            if (i === text.length - 1) j++;
            break;
          }
          if (!"dtq".includes(letter)) destructive = true;
        }
      }
    }
  } else if (sub === "restore") {
    let staged = false;
    let worktree = false;
    for (let j = 0; j < args.length; j++) {
      const text = args[j];
      if (text.startsWith("--")) {
        const opt = text.split("=")[0];
        if (opt === "--staged") staged = true;
        else if (opt === "--worktree") worktree = true;
        else if (opt === "--source") {
          if (!text.includes("=")) j++;
        } else if (!RESTORE_LONG.has(opt)) {
          // An abbreviation such as `--work` may be `--worktree`.
          unknown = true;
          destructive = true;
        }
      } else if (shortGroup(text)) {
        for (let i = 1; i < text.length; i++) {
          const letter = text[i];
          if (letter === "S") staged = true;
          else if (letter === "W") worktree = true;
          else if (letter === "s") {
            if (i === text.length - 1) j++;
            break;
          } else if (letter !== "q") unknown = true;
        }
      }
    }
    destructive ||= !staged || worktree;
  } else if (sub === "reset") destructive = args.some((text) => abbrev(longName(text), "--hard"));
  else if (sub === "clean") {
    destructive = args.some(
      (text) => abbrev(longName(text), "--force") || (shortGroup(text) && text.includes("f")),
    );
  }
  // Plan mode: deleting, force-resetting, renaming, or copying a branch.
  const branchChange =
    sub === "branch" &&
    args.some(
      (text) =>
        ["--delete", "--force", "--move", "--copy"].some((full) => abbrev(longName(text), full)) ||
        (shortGroup(text) && /[dDfmMcC]/.test(text)),
    );
  return {
    sub,
    force,
    destructive: force || destructive,
    mutating: GIT_MUTATING.has(sub) || branchChange,
    redirected,
    harmless:
      (sub === "push" || sub === "checkout" || sub === "restore") &&
      !unknown &&
      !force &&
      !destructive,
  };
}

/**
 * Words of a command that are text, never run: a `git commit|tag` message,
 * and the arguments of `echo`/`printf` and a `grep`/`rg` pattern when the
 * command is the last pipeline stage without redirection. A word with a
 * substitution is never text.
 */
function textWords(cmd: Cmd): Set<Word> {
  const out = new Set<Word>();
  const { args, walk: w } = cmd;
  if (cmd.dialect !== "posix" || w.open || !w.cands.length) return out;
  const at = w.cands[w.cands.length - 1];
  const name = base(args[at], "posix");
  const rest = args.slice(at + 1);
  const plainOutput = cmd.last && !cmd.redirected;
  if ((name === "echo" || name === "printf") && plainOutput) {
    for (const word of rest) out.add(word);
  } else if (/^(grep|egrep|fgrep|rg)$/.test(name) && plainOutput) {
    let pattern: Word | undefined;
    for (let j = 0; j < rest.length; j++) {
      const text = rest[j].text;
      if (text === "-e" || text === "--regexp") {
        if (rest[j + 1]) out.add(rest[j + 1]);
        pattern = rest[++j];
      } else if (text.startsWith("--regexp=") || /^-e./.test(text)) {
        out.add(rest[j]);
        pattern = rest[j];
      }
    }
    if (!pattern) {
      for (let j = 0; j < rest.length; j++) {
        if (rest[j].text === "--") {
          if (rest[j + 1]) out.add(rest[j + 1]);
          break;
        }
        if (!rest[j].text.startsWith("-")) {
          out.add(rest[j]);
          break;
        }
      }
    }
  } else if (name === "git") {
    let k = at + 1;
    while (k < args.length && args[k].text.startsWith("-")) {
      k += GIT_GLOBAL_VALUES.has(args[k].text) ? 2 : 1;
    }
    const sub = args[k]?.text;
    if (sub === "commit" || sub === "tag") {
      for (let j = k + 1; j < args.length; j++) {
        const text = args[j].text;
        if (text === "--message" && args[j + 1]) out.add(args[++j]);
        else if (text.startsWith("--message=")) out.add(args[j]);
        else if (/^-[A-Za-z]*m$/.test(text) && args[j + 1]) out.add(args[++j]);
        else if (/^-[A-Za-z]*m./.test(text)) out.add(args[j]);
      }
    }
  }
  for (const word of out) if (word.subFrom >= 0) out.delete(word);
  return out;
}

type ParseState = {
  a: Analysis;
  src: string;
  i: number;
  dialect: Dialect;
  depth: number;
  nest: number;
  /** Raw command text: offsets are meaningful. */
  raw: boolean;
  closer: string | null;
  heredocs: { delim: string; strip: boolean }[];
};

/** Splits a shell command into simple commands, including nested and re-read ones. */
function analyzeShell(command: string, dialect: Dialect): Analysis {
  const a: Analysis = { cmds: [], complete: true };
  let src = command;
  if (dialect === "posix" && /\\\r?\n/.test(src)) {
    // Offsets no longer map to the raw text, so nothing is suppressed.
    src = src.replace(/\\\r?\n/g, "");
    a.complete = false;
  }
  parseText(a, src, dialect, 0, true);
  return a;
}

function parseText(a: Analysis, src: string, dialect: Dialect, depth: number, raw = false) {
  if (!src.trim()) return;
  if (depth > MAX_REREAD) {
    a.complete = false;
    return;
  }
  const s: ParseState = { a, src, i: 0, dialect, depth, nest: 0, raw, closer: null, heredocs: [] };
  parseList(s, null, raw);
  if (s.heredocs.length) a.complete = false;
}

function nested(s: ParseState, closer: string, run: () => void) {
  if (s.nest >= MAX_NEST) {
    s.a.complete = false;
    s.i = s.src.length;
    return;
  }
  const saved = s.closer;
  s.nest++;
  s.closer = closer;
  run();
  s.closer = saved;
  s.nest--;
}

function parseList(s: ParseState, closer: string | null, top: boolean) {
  const { src, dialect } = s;
  const posix = dialect === "posix";
  const ps = dialect === "powershell";
  let words: Word[] = [];
  let stage = 0;
  let redirected = false;
  let target = false;
  let cont = false;
  const finish = (pipe: boolean) => {
    if (words.length) {
      const args = words.filter((word) => !word.redirect);
      const splits: string[] = [];
      const cmd: Cmd = {
        dialect,
        words,
        args,
        walk: walk(args, dialect, splits),
        stage,
        last: !pipe,
        redirected,
        top,
      };
      s.a.cmds.push(cmd);
      reread(s, cmd, splits);
    }
    words = [];
    redirected = false;
    target = false;
    stage = pipe ? stage + 1 : 0;
    cont = pipe;
  };
  const separate = (continues: boolean) => {
    finish(false);
    cont = continues;
  };
  while (s.i < src.length) {
    const c = src[s.i];
    const next = src[s.i + 1];
    if (c === " " || c === "\t" || c === "\r") {
      s.i++;
    } else if (c === "\n") {
      s.i++;
      if (s.heredocs.length) readHeredocs(s);
      if (!cont) separate(false);
    } else if (closer && c === closer) {
      s.i++;
      finish(false);
      return;
    } else if (c === ")" || (ps && (c === "{" || c === "}"))) {
      // A stray `)` is a case pattern or a syntax error.
      if (c === ")") s.a.complete = false;
      s.i++;
      separate(false);
    } else if (c === ";" || (dialect === "cmd" && c === "&" && next !== "&")) {
      s.i += next === ";" ? 2 : 1;
      separate(false);
    } else if (c === "&") {
      if (next === "&") {
        s.i += 2;
        separate(true);
      } else if (posix && next === ">") {
        s.i += src[s.i + 2] === ">" ? 3 : 2;
        redirected = target = true;
      } else if (ps) {
        s.i++;
        words.push(literalWord("&", s.i - 1));
      } else {
        s.i++;
        separate(false);
      }
    } else if (c === "|") {
      if (next === "|") {
        s.i += 2;
        separate(true);
      } else {
        s.i += posix && next === "&" ? 2 : 1;
        finish(true);
      }
    } else if (c === "(") {
      if (posix && words.length && /^\s*\)/.test(src.slice(s.i + 1, s.i + 8))) {
        // `f() { … }`: the body follows as its own commands.
        s.i = src.indexOf(")", s.i) + 1;
        separate(false);
      } else {
        separate(false);
        s.i++;
        nested(s, ")", () => parseList(s, ")", false));
      }
    } else if (ps && c === "<" && next === "#") {
      const end = src.indexOf("#>", s.i + 2);
      const stop = end < 0 ? src.length : end + 2;
      if (end < 0) s.a.complete = false;
      s.i = stop;
    } else if ((c === "<" || c === ">") && !(posix && next === "(")) {
      if (posix && src.startsWith("<<<", s.i)) {
        s.i += 3;
      } else if (posix && next === "<") {
        s.i += 2;
        const strip = src[s.i] === "-";
        if (strip) s.i++;
        while (src[s.i] === " " || src[s.i] === "\t") s.i++;
        const delim = readWord(s);
        s.heredocs.push({ delim: delim?.text ?? "", strip });
        s.a.complete = false;
        redirected = true;
        continue;
      } else {
        s.i++;
        while (s.i < src.length && ">&|".includes(src[s.i])) s.i++;
      }
      redirected = target = true;
    } else if (c === "#" && dialect !== "cmd") {
      const end = src.indexOf("\n", s.i);
      const stop = end < 0 ? src.length : end;
      s.i = stop;
    } else {
      const word = readWord(s);
      if (!word) {
        s.i++;
        continue;
      }
      cont = false;
      if (target) {
        word.redirect = true;
        target = false;
      } else if (
        posix &&
        /^\d+$/.test(word.text) &&
        !word.quoted &&
        (src[s.i] === "<" || src[s.i] === ">")
      ) {
        continue;
      }
      if (posix && !word.quoted && !word.expand && word.text === "case") s.a.complete = false;
      words.push(word);
    }
  }
  if (closer) s.a.complete = false;
  finish(false);
}

function literalWord(text: string, start: number): Word {
  return {
    text,
    name: text,
    plain: text,
    quoted: false,
    expand: false,
    subFrom: -1,
    subTo: -1,
    redirect: false,
    start,
    end: start + text.length,
  };
}

/** Reads here-document bodies after a newline and re-reads each as one command line. */
function readHeredocs(s: ParseState) {
  const { src } = s;
  for (const { delim, strip } of s.heredocs.splice(0)) {
    let body = "";
    let found = false;
    while (s.i < src.length) {
      const end = src.indexOf("\n", s.i);
      const stop = end < 0 ? src.length : end;
      const line = src.slice(s.i, stop);
      s.i = end < 0 ? src.length : end + 1;
      if ((strip ? line.replace(/^\t+/, "") : line) === delim) {
        found = true;
        break;
      }
      body += `${line}\n`;
    }
    if (!found) s.a.complete = false;
    parseText(s.a, body, s.dialect, s.depth + 1);
  }
}

function readWord(s: ParseState): Word | null {
  const { src, dialect } = s;
  const posix = dialect === "posix";
  const ps = dialect === "powershell";
  const escape = posix ? "\\" : ps ? "`" : "^";
  const breaks = posix ? " \t\r\n;&|()<>" : ps ? " \t\r\n;&|(){}" : " \t\r\n&|()<>";
  const start = s.i;
  let text = "";
  let name = "";
  let plain = "";
  let naming = true;
  let plainOpen = true;
  let quoted = false;
  let expand = false;
  let subFrom = -1;
  let subTo = -1;
  let ansi = false;
  const add = (chars: string) => {
    text += chars;
    if (naming) name += chars;
    if (plainOpen) plain += chars;
  };
  const cut = () => {
    naming = false;
    plainOpen = false;
    expand = true;
  };
  const substitute = (closer: string) => {
    if (subFrom < 0) subFrom = s.a.cmds.length;
    nested(s, closer, () => parseList(s, closer, false));
    subTo = s.a.cmds.length;
    cut();
  };
  /** Skips a balanced `open…close` region starting at `s.i`; true when closed. */
  const skipBalanced = (open: string, close: string) => {
    let depth = 0;
    for (let j = s.i; j < src.length; j++) {
      if (src[j] === open) depth++;
      else if (src[j] === close && --depth === 0) {
        add(src.slice(s.i, j + 1));
        s.i = j + 1;
        return true;
      }
    }
    s.a.complete = false;
    s.i = src.length;
    return false;
  };
  /** `$…` in POSIX or PowerShell; `s.i` is at the `$`. */
  const dollar = (inQuotes: boolean) => {
    const next = src[s.i + 1];
    if (next === "(" && posix && src[s.i + 2] === "(") {
      s.i++;
      cut();
      skipBalanced("(", ")");
    } else if (next === "(") {
      s.i += 2;
      substitute(")");
    } else if (next === "{") {
      cut();
      s.i++;
      skipBalanced("{", "}");
    } else if (posix && !inQuotes && (next === "'" || next === '"')) {
      // `$'…'` and `$"…"` read like the plain quotes; no ANSI-C decoding.
      ansi = next === "'";
      s.i++;
    } else {
      const m = (ps ? /^\$[\w:?^$]+/ : /^\$(?:[A-Za-z_]\w*|[0-9#?$!@*-])/).exec(src.slice(s.i));
      if (m) {
        cut();
        add(m[0]);
        s.i += m[0].length;
      } else {
        add("$");
        s.i++;
      }
    }
  };
  while (s.i < src.length) {
    const c = src[s.i];
    if (posix && s.i === start && (c === "<" || c === ">") && src[s.i + 1] === "(") {
      s.i += 2;
      substitute(")");
      continue;
    }
    if (breaks.includes(c)) break;
    if (c === "`" && posix && s.closer === "`") break;
    if (c === escape) {
      plainOpen = false;
      if (s.i + 1 < src.length) {
        add(src[s.i + 1]);
        s.i += 2;
      } else {
        add(c);
        s.i++;
      }
    } else if (c === "'" && dialect !== "cmd") {
      quoted = true;
      plainOpen = false;
      let j = s.i + 1;
      let body = "";
      let closed = false;
      while (j < src.length) {
        if (src[j] === "'") {
          if (ps && src[j + 1] === "'") {
            body += "'";
            j += 2;
            continue;
          }
          closed = true;
          break;
        }
        body += src[j++];
      }
      // `$'…'` decodes escapes; with a backslash the quote may end elsewhere.
      if (ansi && body.includes("\\")) s.a.complete = false;
      ansi = false;
      if (closed) {
        add(body);
        s.i = j + 1;
      } else {
        s.a.complete = false;
        const end = src.indexOf("\n", s.i);
        const stop = end < 0 ? src.length : end;
        add(src.slice(s.i + 1, stop));
        s.i = stop;
        break;
      }
    } else if (c === '"') {
      quoted = true;
      plainOpen = false;
      const open = s.i;
      const mark = { text: text.length, name: name.length, naming };
      s.i++;
      let closed = false;
      while (s.i < src.length) {
        const d = src[s.i];
        if (d === '"') {
          if (ps && src[s.i + 1] === '"') {
            add('"');
            s.i += 2;
            continue;
          }
          closed = true;
          s.i++;
          break;
        }
        if (posix && d === "\\" && s.i + 1 < src.length && '"$`\\'.includes(src[s.i + 1])) {
          add(src[s.i + 1]);
          s.i += 2;
        } else if (ps && d === "`" && s.i + 1 < src.length) {
          add(src[s.i + 1]);
          s.i += 2;
        } else if (d === "$" && dialect !== "cmd") {
          dollar(true);
        } else if (posix && d === "`") {
          if (s.closer === "`") break;
          s.i++;
          substitute("`");
        } else {
          add(d);
          s.i++;
        }
      }
      if (!closed) {
        // Unterminated: plain text up to the next newline.
        s.a.complete = false;
        text = text.slice(0, mark.text);
        name = name.slice(0, mark.name);
        naming = mark.naming;
        const end = src.indexOf("\n", open);
        const stop = end < 0 ? src.length : end;
        add(src.slice(open + 1, stop));
        s.i = stop;
        break;
      }
    } else if (c === "$" && dialect !== "cmd") {
      dollar(false);
    } else if (c === "`" && posix) {
      s.i++;
      substitute("`");
    } else if (c === "%" && dialect === "cmd") {
      cut();
      add(c);
      s.i++;
    } else {
      add(c);
      s.i++;
    }
  }
  if (s.i === start) return null;
  return {
    text,
    name,
    plain,
    quoted,
    expand,
    subFrom,
    subTo,
    redirect: false,
    start,
    end: s.i,
  };
}

/**
 * Re-reads text that runs as commands: quoted words that are not text
 * arguments (`bash -c "…"`, `ssh host "…"`, `watch "…"`), the word after a
 * shell's `-c`, `eval` arguments, `cmd /c …`, and `env -S` strings.
 */
function reread(s: ParseState, cmd: Cmd, splits: string[]) {
  const { a, depth } = s;
  const code = (text: string, dialect: Dialect = cmd.dialect) =>
    parseText(a, text, dialect, depth + 1);
  const texts = textWords(cmd);
  for (const word of cmd.words) if (word.quoted && !texts.has(word)) code(word.text);
  for (const split of splits) code(split);
  const { args, walk: w } = cmd;
  for (const at of w.cands) {
    const name = base(args[at], cmd.dialect);
    if (SHELL_NAMES.test(name) || name === "su") {
      for (let j = at + 1; j + 1 < args.length; j++) {
        if (/^-[A-Za-z]*c$/.test(args[j].text) && !args[j + 1].quoted) code(args[j + 1].text);
      }
    } else if (name === "eval") {
      code(
        args
          .slice(at + 1)
          .map((word) => word.text)
          .join(" "),
      );
    } else if (name === "cmd") {
      for (let j = at + 1; j < args.length; j++) {
        const text = args[j].text;
        if (/^\/[ck]/i.test(text)) {
          const rest = [text.slice(2), ...args.slice(j + 1).map((word) => word.text)];
          code(rest.join(" "), "cmd");
          break;
        }
        if (!/^\/([sqdau]|[efv]:.*)$/i.test(text)) break;
      }
    }
  }
}

type Additions = { risks: Set<RiskCode>; floor: Set<FloorCode>; mutating: boolean };

/** Risks the parser finds; they are added to the regex rules, never removed. */
function shellAdditions(a: Analysis): Additions {
  const risks = new Set<RiskCode>();
  const floor = new Set<FloorCode>();
  let mutating = false;
  let downloaded = false;
  const names = (cmd: Cmd) => cmd.walk.cands.map((at) => base(cmd.args[at], cmd.dialect));
  const downloads = (cmd: Cmd) => names(cmd).some((name) => DOWNLOADER_NAMES.test(name));
  for (const cmd of a.cmds) {
    const own = names(cmd);
    if (own.some((name) => PRIVILEGE_NAMES.has(name))) {
      risks.add("destructive:privilege");
      floor.add("privilege");
    }
    const runs = own.some((name) => INTERPRETER_NAMES.test(name));
    const sources = own.some((name) => name === "source" || name === "." || name === "eval");
    let remote = runs && cmd.stage > 0 && downloaded;
    if (!remote && (runs || sources)) {
      remote = cmd.words.some(
        (word) => word.subFrom >= 0 && a.cmds.slice(word.subFrom, word.subTo).some(downloads),
      );
    }
    if (remote) {
      risks.add("destructive:remote_script");
      floor.add("remote_script");
    }
    if (own.some((name) => DOWNLOADER_NAMES.test(name))) downloaded = true;
    cmd.walk.cands.forEach((at, index) => {
      if (own[index] !== "git") return;
      const verdict = gitVerdict(cmd.args, at);
      if (verdict.destructive) risks.add("destructive:destructive_git");
      if (verdict.force) floor.add("force_push");
      if (verdict.mutating) mutating = true;
    });
  }
  return { risks, floor, mutating };
}

type Evidence = {
  /** Spans of text words (kind "message"). */
  text: [number, number][];
  /** The input is a harmless git push, checkout, or restore (kind "git"). */
  git: boolean;
};

/**
 * True when the whole command is literal words: no separator, pipe,
 * redirection, expansion, substitution, grouping, glob, `~`, comment,
 * backslash, or line break outside quotes, and no `$`, backtick, backslash,
 * or line break inside them.
 */
function literalCommand(command: string) {
  let quote = "";
  for (const c of command) {
    if (c === "\n" || c === "\r") return false;
    if (quote === "'") {
      if (c === "'") quote = "";
    } else if (quote === '"') {
      if (c === '"') quote = "";
      else if ("$`\\".includes(c)) return false;
    } else if (c === "'" || c === '"') quote = c;
    else if (";&|<>$`(){}*?[]~#\\".includes(c)) return false;
  }
  return quote === "";
}

const TEXT_COMMANDS = new Set(["echo", "printf", "grep", "rg"]);

/**
 * `rg` options that run a program: `--pre` and `--pre-glob` (a preprocessor
 * per file) and `--hostname-bin` (for hyperlinks). rg does not accept
 * abbreviated long options, so the exact names are complete.
 */
const RG_RUNS = ["--pre", "--pre-glob", "--hostname-bin"];

/**
 * Evidence that a regex hit is not a command. It exists only when the whole
 * input is one simple command of literal words with no leading assignment:
 * `git commit|tag` with the hit in its message, `echo`/`printf`/`grep`/`rg`
 * with the hit in an argument (message), or a `git push|checkout|restore`
 * without global options whose options are all known and harmless (git).
 * A text command never runs its arguments, except `printf -v` (bash
 * evaluates an array subscript such as `a[$(…)]`) and the `rg` options in
 * `RG_RUNS`; those get no message evidence. Options are read from the
 * unquoted word, so `"-v"` counts as `-v`.
 */
function evidence(a: Analysis, command: string): Evidence | null {
  if (!a.complete || a.cmds.length !== 1 || !literalCommand(command)) return null;
  const [cmd] = a.cmds;
  if (cmd.dialect !== "posix" || !cmd.top || cmd.redirected || cmd.walk.open) return null;
  if (cmd.walk.cands[0] !== 0 || cmd.words.some((word) => word.redirect || word.expand)) {
    return null;
  }
  const [head, sub] = cmd.args;
  const name = command.slice(head.start, head.end);
  const out: Evidence = { text: [], git: false };
  const span = (word: Word): [number, number] => [word.start, word.end];
  if (TEXT_COMMANDS.has(name)) {
    const rest = cmd.args.slice(1);
    if (name === "printf" && rest.some((word) => word.text.startsWith("-v"))) return out;
    const runs = (text: string) =>
      RG_RUNS.some((opt) => text === opt || text.startsWith(`${opt}=`));
    if (name === "rg" && rest.some((word) => runs(word.text))) return out;
    // Every argument is text, so one span covers them all and a hit across
    // unquoted words (`echo run npm install first`) is text too.
    if (rest.length) out.text = [[rest[0].start, rest[rest.length - 1].end]];
  } else if (name === "git" && sub) {
    const subName = command.slice(sub.start, sub.end);
    if (subName === "commit" || subName === "tag") out.text = [...textWords(cmd)].map(span);
    else if (["push", "checkout", "restore"].includes(subName)) {
      out.git = gitVerdict(cmd.args, 0).harmless;
    }
  }
  return out;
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
 * Why a regex hit was dropped: a commit message, or an echo, printf, grep, or
 * rg argument (`message`: privilege, recursive_removal, system,
 * raw_disk_write, recursive_permission, package_change, package_install), or
 * a git command the parser reads as not destructive (`git`, destructive_git
 * and force_push only).
 */
export type SuppressKind = "message" | "git";

export type Explanation = Classification & {
  suppressed: { code: RiskCode; kind: SuppressKind }[];
};

const globalCopy = (re: RegExp) =>
  new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
const DANGEROUS_BASH_ALL = DANGEROUS_BASH.map((rule) => globalCopy(rule.re));
const FORCE_PUSH_ALL = globalCopy(FORCE_PUSH);

/**
 * Evidence kinds that may explain a hit of each rule id; other rules
 * (`remote_script`, `fork_bomb`) are never dropped. A floor code (`privilege`,
 * `system`) disappears only through `message` evidence, which exists only for
 * a single literal text command that runs none of its arguments.
 */
const EVIDENCE_OF_RULE: Record<string, SuppressKind[]> = {
  privilege: ["message"],
  recursive_removal: ["message"],
  system: ["message"],
  raw_disk_write: ["message"],
  recursive_permission: ["message"],
  package_change: ["message"],
  package_install: ["message"],
  destructive_git: ["git"],
  force_push: ["git"],
};

function spansOf(re: RegExp, text: string): [number, number][] {
  return [...text.matchAll(re)].map((m) => [m.index, m.index + m[0].length]);
}

/** The matched keyword of a hit, without the separator or space around it. */
function keySpan(command: string, [start, end]: [number, number]): [number, number] {
  if (command.startsWith("$(", start)) start += 2;
  while (start < end && /[\s;&|(\x60]/.test(command[start])) start++;
  while (end > start && /\s/.test(command[end - 1])) end--;
  return [start, end];
}

const inside = ([start, end]: [number, number], spans: [number, number][]) =>
  spans.some(([from, to]) => from <= start && end <= to);

/** The evidence kind that explains every span of a hit, or undefined. */
function explainHit(
  command: string,
  spans: [number, number][],
  kinds: SuppressKind[],
  ev: Evidence,
): SuppressKind | undefined {
  let kind: SuppressKind | undefined;
  for (const span of spans) {
    if (kinds.includes("message") && inside(keySpan(command, span), ev.text)) kind = "message";
    else if (kinds.includes("git") && ev.git) kind = "git";
    else return undefined;
  }
  return kind;
}

/**
 * Tokens of a shell command that name a path: anything with a separator,
 * a leading `.` or `~`, or a drive letter. Flags and URLs are skipped.
 */
/**
 * Windows home variables at the start of a path: PowerShell `$env:USERPROFILE`,
 * cmd `%USERPROFILE%`, and the Git Bash forms.
 */
const WINDOWS_HOME =
  /^(?:\$env:USERPROFILE|\$\{env:USERPROFILE\}|%USERPROFILE%|\$USERPROFILE|\$\{USERPROFILE\}|\$env:HOME)(?=$|[\\/])/i;

function commandPaths(command: string, windows: boolean) {
  const out: string[] = [];
  // A word starts after whitespace, a separator, a redirection, a subshell,
  // or a backtick, so `cat<~/x` and `echo x>>/etc/hosts` yield their paths.
  for (const raw of command.match(/(?:^|[\s;|&()<>\x60])[^\s;|&()<>\x60]+/g) ?? []) {
    const token = raw.replace(/^[\s;|&()<>\x60]/, "").replace(/^['"]|['"]$/g, "");
    if (!token || token.startsWith("-") || token.includes("://")) continue;
    const path =
      /^\$(HOME|\{HOME\})$/.test(token) ||
      (windows && WINDOWS_HOME.test(token)) ||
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
    return (windows ? bare.replace(WINDOWS_HOME, home) : bare)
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

  const explain = (name: string, input: Record<string, unknown>): Explanation => {
    const risks = new Set<RiskCode>();
    const floor = new Set<FloorCode>();
    const suppressed: Explanation["suppressed"] = [];
    const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
    const target = text("path");
    if (SHELL_TOOLS.has(name)) {
      const command = text("command");
      if (command.trim()) {
        // Every regex rule runs on the raw text. On the bash
        // tool a hit is dropped only when the parser explains each of its
        // matches; parser findings are then added on top.
        const dialect = name === "powershell" ? "powershell" : "posix";
        const analysis = analyzeShell(command, dialect);
        const ev = name === "bash" ? evidence(analysis, command) : null;
        const hits: { risk?: RiskCode; floor?: FloorCode; kind?: SuppressKind }[] = [];
        const hit = (
          re: RegExp,
          id: string,
          risk: RiskCode | undefined,
          code: FloorCode | undefined,
        ) => {
          const spans = spansOf(re, command);
          if (!spans.length) return;
          const kinds = EVIDENCE_OF_RULE[id] ?? [];
          hits.push({
            risk,
            floor: code,
            kind: ev ? explainHit(command, spans, kinds, ev) : undefined,
          });
        };
        DANGEROUS_BASH.forEach((rule, index) =>
          hit(DANGEROUS_BASH_ALL[index], rule.id, `destructive:${rule.id}`, FLOOR_OF_RULE[rule.id]),
        );
        hit(FORCE_PUSH_ALL, "force_push", undefined, "force_push");
        for (const { risk, floor: code, kind } of hits) {
          if (kind) continue;
          if (risk) risks.add(risk);
          if (code) floor.add(code);
        }
        for (const { risk, floor: code, kind } of hits) {
          if (!kind) continue;
          if (risk && !risks.has(risk) && !suppressed.some((item) => item.code === risk)) {
            suppressed.push({ code: risk, kind });
          }
          if (code && !floor.has(code) && !suppressed.some((item) => item.code === code)) {
            suppressed.push({ code, kind });
          }
        }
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
        const added = shellAdditions(analysis);
        for (const code of added.risks) risks.add(code);
        for (const code of added.floor) floor.add(code);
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
    // A code that a parser finding added back is not suppressed.
    const dropped = suppressed.filter(
      ({ code }) => !risks.has(code) && !floor.has(code as FloorCode),
    );
    return { risks: [...risks], floor: [...floor], suppressed: dropped };
  };

  const classify = (name: string, input: Record<string, unknown>): Classification => {
    const { risks, floor } = explain(name, input);
    return { risks, floor };
  };

  return { classify, explain };
}
