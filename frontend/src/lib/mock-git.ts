import type { CommitResult, FileHunks, Hunk, Status } from "../mygo";

/**
 * The browser preview's repository: staging moves hunks between the two
 * sides and a commit drops the staged ones. Layout only; Git itself is
 * tested in internal/gitx.
 */
type MockFile = {
  path: string;
  oldPath?: string;
  status: string;
  unstaged: Hunk[];
  staged: Hunk[];
  /** Sides changed only as a whole file, with the reason Go would report. */
  wholeUnstaged?: string;
  wholeStaged?: string;
  patch?: string;
};

let nextHunk = 0;
function hunk(header: string, lines: string[]): Hunk {
  return {
    id: `mock-${++nextHunk}`,
    header,
    lines,
    additions: lines.filter((l) => l.startsWith("+")).length,
    deletions: lines.filter((l) => l.startsWith("-")).length,
  };
}

function initialFiles(): MockFile[] {
  return [
    {
      path: "src/cache/watch.ts",
      status: "M",
      unstaged: [
        hunk("@@ -45,5 +45,7 @@ export function watch(", [
          '   if (event.kind === "rename") {',
          "     invalidate(event.oldPath)",
          "+    invalidate(event.newPath)",
          "+    cache.delete(event.newPath)",
          "   }",
          " ",
          "   return entry",
        ]),
        hunk("@@ -60,3 +62,4 @@ export function watch(", [
          "   cache.set(event.path, entry)",
          "+  // tests cover rename + invalidate",
          " }",
          " ",
        ]),
      ],
      staged: [],
    },
    {
      path: "tests/cache.test.ts",
      status: "M",
      unstaged: [
        hunk('@@ -12,3 +12,4 @@ describe("cache", () => {', [
          '   it("invalidates on rename", () => {',
          "-    expect(cache.size).toBe(1)",
          "+    expect(cache.size).toBe(0)",
          "+    expect(watcher.calls).toEqual([])",
          "   })",
        ]),
      ],
      staged: [
        hunk("@@ -1,2 +1,3 @@", [
          ' import { describe, it } from "vitest"',
          '+import { watcher } from "./fixtures"',
          " ",
        ]),
      ],
    },
    { path: "src/cache/index.ts", status: "D", unstaged: [], staged: [], wholeStaged: "deleted" },
    {
      path: "src/cache/invalidate.ts",
      status: "A",
      unstaged: [],
      staged: [],
      wholeStaged: "new",
      patch:
        "@@ -0,0 +1,3 @@\n+export function invalidate(path: string) {\n+  cache.delete(path)\n+}\n",
    },
    {
      path: "src/cache/events.ts",
      oldPath: "src/cache/watch-events.ts",
      status: "R",
      unstaged: [],
      staged: [],
      wholeStaged: "renamed",
    },
    {
      path: "src/cache/rename-fixture.ts",
      status: "??",
      unstaged: [],
      staged: [],
      wholeUnstaged: "untracked",
      patch:
        '@@ -0,0 +1,2 @@\n+export const renamed = "after.ts"\n+export const original = "before.ts"\n',
    },
  ];
}

let files = initialFiles();

/** Restores the preview repository; tests call it between cases. */
export function resetMockGit() {
  files = initialFiles();
}

function find(path: string): MockFile {
  const file = files.find((f) => f.path === path);
  if (!file) throw new Error("path does not name exactly one changed file");
  return file;
}

function count(hunks: Hunk[], key: "additions" | "deletions") {
  return hunks.reduce((total, h) => total + h[key], 0);
}

export function mockGitStatus(): Status {
  return {
    isRepo: true,
    root: "/Users/you/Projects/atlas",
    branch: "fix/cache-rename",
    upstream: "origin/fix/cache-rename",
    ahead: 1,
    behind: 0,
    needsTrust: false,
    files: files.map((f) => {
      const all = [...f.unstaged, ...f.staged];
      const patchAdds = (f.patch ?? "").split("\n").filter((l) => l.startsWith("+")).length;
      return {
        path: f.path,
        ...(f.oldPath ? { oldPath: f.oldPath } : {}),
        status: f.status,
        staged: f.staged.length > 0 || Boolean(f.wholeStaged),
        unstaged: f.unstaged.length > 0 || Boolean(f.wholeUnstaged),
        additions: count(all, "additions") + patchAdds,
        deletions: count(all, "deletions") + (f.status === "D" ? 12 : 0),
        binary: false,
      };
    }),
  };
}

export function mockDiff(path: string): string {
  const file = files.find((f) => f.path === path);
  if (!file) return "";
  const hunks = [...file.staged, ...file.unstaged];
  return (file.patch ?? "") + hunks.map((h) => [h.header, ...h.lines].join("\n")).join("\n") + "\n";
}

export function mockHunks(path: string): FileHunks {
  const file = files.find((f) => f.path === path);
  if (!file) return { path, unstaged: { hunks: [] }, staged: { hunks: [] } };
  return {
    path,
    unstaged: {
      hunks: file.unstaged,
      ...(file.wholeUnstaged ? { whole: file.wholeUnstaged, patch: file.patch } : {}),
    },
    staged: {
      hunks: file.staged,
      ...(file.wholeStaged ? { whole: file.wholeStaged, patch: file.patch } : {}),
    },
  };
}

function take(from: Hunk[], ids: string[]): Hunk[] {
  const moved = from.filter((h) => ids.includes(h.id));
  if (moved.length !== ids.length) {
    throw new Error("the file changed since its changes were shown; review them again");
  }
  return moved;
}

function prune() {
  files = files.filter(
    (f) => f.unstaged.length + f.staged.length > 0 || f.wholeStaged || f.wholeUnstaged,
  );
}

export function mockStageHunks(path: string, ids: string[]) {
  const file = find(path);
  const moved = take(file.unstaged, ids);
  file.unstaged = file.unstaged.filter((h) => !moved.includes(h));
  file.staged = [...file.staged, ...moved];
}

export function mockUnstageHunks(path: string, ids: string[]) {
  const file = find(path);
  const moved = take(file.staged, ids);
  file.staged = file.staged.filter((h) => !moved.includes(h));
  file.unstaged = [...file.unstaged, ...moved];
}

export function mockDiscardHunks(path: string, ids: string[]) {
  const file = find(path);
  const gone = take(file.unstaged, ids);
  file.unstaged = file.unstaged.filter((h) => !gone.includes(h));
  prune();
}

export function mockStageFile(path: string) {
  const file = find(path);
  if (file.wholeUnstaged === "untracked") {
    file.status = "A";
    file.wholeStaged = "new";
  } else if (file.wholeUnstaged) {
    file.wholeStaged = file.wholeUnstaged;
  }
  file.wholeUnstaged = undefined;
  file.staged = [...file.staged, ...file.unstaged];
  file.unstaged = [];
}

export function mockUnstageFile(path: string) {
  const file = find(path);
  if (file.status === "A" || file.status === "R") {
    file.status = "??";
    file.oldPath = undefined;
    file.wholeUnstaged = "untracked";
  } else if (file.wholeStaged) {
    file.wholeUnstaged = file.wholeStaged;
  }
  file.wholeStaged = undefined;
  file.unstaged = [...file.staged, ...file.unstaged];
  file.staged = [];
}

export function mockCommit(message: string): CommitResult {
  if (!message.trim()) throw new Error("a commit message is required");
  if (!files.some((f) => f.staged.length > 0 || f.wholeStaged)) {
    throw new Error("nothing is staged");
  }
  for (const file of files) {
    file.staged = [];
    file.wholeStaged = undefined;
    if (!file.wholeUnstaged) file.patch = undefined;
    if (file.unstaged.length > 0 && file.status !== "??") file.status = "M";
  }
  prune();
  return { hash: "4f1c2ab", subject: message.trim().split("\n")[0]! };
}
