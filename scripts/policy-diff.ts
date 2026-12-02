// Lists every corpus input whose approval result differs between two
// policies: the removed-asks list P-081 requires in a PR that drops an ask.
//
//   bun scripts/policy-diff.ts <old policy module> <new policy module>
//
// Each module exports `createPolicy` (bridge.ts or a frozen oracle).
import { resolve } from "node:path";
import {
  bashCorpus,
  POSIX_OPTIONS,
  windowsCorpus,
  WINDOWS_OPTIONS,
} from "../internal/bridge/testdata/policy-corpus";

type Result = { risks: string[]; floor: string[] };
export type CreatePolicy = (options: any) => {
  classify: (tool: string, input: Record<string, unknown>) => Result;
};

/** One policy run: a label, the tool, the policy options, and the inputs. */
export type Run = { label: string; tool: string; options: unknown; corpus: string[] };

export type Row = {
  run: string;
  command: string;
  removed: string[];
  added: string[];
  old: Result;
  new: Result;
};

/** The three runs the no-regression test covers. */
export function defaultRuns(): Run[] {
  const windows = windowsCorpus();
  return [
    { label: "bash/linux", tool: "bash", options: POSIX_OPTIONS, corpus: bashCorpus() },
    { label: "bash/win32", tool: "bash", options: WINDOWS_OPTIONS, corpus: windows },
    { label: "powershell/win32", tool: "powershell", options: WINDOWS_OPTIONS, corpus: windows },
  ];
}

const codes = (result: Result) => new Set([...result.risks, ...result.floor]);
const sorted = (result: Result): Result => ({
  risks: [...result.risks].sort(),
  floor: [...result.floor].sort(),
});

/** Every input of every run whose risk or floor codes differ, sorted. */
export function diffPolicies(oldCreate: CreatePolicy, newCreate: CreatePolicy, runs: Run[]) {
  const rows: Row[] = [];
  for (const run of runs) {
    const before = oldCreate(run.options);
    const after = newCreate(run.options);
    for (const command of new Set(run.corpus)) {
      const old = sorted(before.classify(run.tool, { command }));
      const now = sorted(after.classify(run.tool, { command }));
      const was = codes(old);
      const is = codes(now);
      const removed = [...was].filter((code) => !is.has(code)).sort();
      const added = [...is].filter((code) => !was.has(code)).sort();
      if (removed.length || added.length) {
        rows.push({ run: run.label, command, removed, added, old, new: now });
      }
    }
  }
  return rows.sort((a, b) => a.run.localeCompare(b.run) || a.command.localeCompare(b.command));
}

const cell = (text: string) =>
  `\`${text.replaceAll("\n", "\\n").replaceAll("\r", "\\r").replaceAll("|", "\\|")}\``;
const list = (items: string[]) => items.join(", ") || "—";
const result = (r: Result) => `${list(r.risks)} / ${list(r.floor)}`;

/**
 * The rows as a Markdown table with counts, sorted by command. Runs with the
 * same change to the same input share one line.
 */
export function markdown(rows: Row[]) {
  const lines = new Map<string, { runs: string[]; row: Row }>();
  for (const row of rows) {
    const key = JSON.stringify([row.command, row.removed, row.added, row.old, row.new]);
    const line = lines.get(key);
    if (line) line.runs.push(row.run);
    else lines.set(key, { runs: [row.run], row });
  }
  const removed = rows.filter((row) => row.removed.length).length;
  const added = rows.filter((row) => row.added.length).length;
  return [
    `${rows.length} changed inputs across runs (${lines.size} lines): ${removed} lose a code, ${added} gain a code.`,
    "",
    "| tool/platform | command | removed codes | added codes | old risks / floor | new risks / floor |",
    "|---|---|---|---|---|---|",
    ...[...lines.values()]
      .sort((a, b) => a.row.command.localeCompare(b.row.command))
      .map(
        ({ runs, row }) =>
          `| ${runs.join(", ")} | ${cell(row.command)} | ${list(row.removed)} | ${list(row.added)} | ${result(row.old)} | ${result(row.new)} |`,
      ),
  ].join("\n");
}

if (import.meta.main) {
  const [oldPath, newPath] = process.argv.slice(2);
  if (!oldPath || !newPath) {
    console.error("usage: bun scripts/policy-diff.ts <old policy module> <new policy module>");
    process.exit(2);
  }
  const load = async (path: string) => (await import(resolve(path))).createPolicy as CreatePolicy;
  const rows = diffPolicies(await load(oldPath), await load(newPath), defaultRuns());
  console.log(markdown(rows));
}
