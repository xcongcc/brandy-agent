// Reads the `go test -json` output of the Windows CI job, prints the output of
// failed tests and builds, and checks the skipped tests against an allowlist in both
// directions: a skip that is not listed fails, and so does a listed test that
// now runs. docs-dev/testing.md describes the allowlist.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Event = {
  Action?: string;
  Package?: string;
  ImportPath?: string;
  Test?: string;
  Output?: string;
  FailedBuild?: string;
};

export type Allowlist = {
  /** `package test` → reason. Test names use underscores for spaces, as go test prints them. */
  skips: Map<string, string>;
  /** Test files that a build tag keeps out of Windows builds; documentation only. */
  tagged: Map<string, string>;
};

const sections = { "[skipped tests]": "skips", "[build-tagged files]": "tagged" } as const;

/** Go prints a test name with every space replaced by an underscore. */
export function goTestName(name: string): string {
  return name.replaceAll(" ", "_");
}

/** Parses the allowlist: `package Test[/subtest]  reason` and `path_test.go  reason` lines. */
export function parseAllowlist(text: string): Allowlist {
  const list: Allowlist = { skips: new Map(), tagged: new Map() };
  let section: keyof Allowlist | undefined;
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    const where = `line ${index + 1}`;
    if (line === "" || line.startsWith("#")) return;
    if (line.startsWith("[")) {
      section = sections[line as keyof typeof sections];
      if (!section) throw new Error(`${where}: unknown section ${line}`);
      return;
    }
    if (!section) throw new Error(`${where}: entry before a section header`);
    if (section === "skips") {
      // The test name may contain single spaces; two or more end it.
      const match = /^(\S+)\s+(\S(?:.*?\S)?)\s{2,}(\S.*)$/.exec(line);
      if (!match) throw new Error(`${where}: want "package Test[/subtest]  reason"`);
      const [, pkg, name, reason] = match;
      const key = `${pkg} ${goTestName(name)}`;
      if (list.skips.has(key)) throw new Error(`${where}: ${key} is listed twice`);
      list.skips.set(key, reason);
    } else {
      const match = /^(\S+)\s+(\S.*)$/.exec(line);
      if (!match) throw new Error(`${where}: want "path_test.go  reason"`);
      const [, file, reason] = match;
      if (list.tagged.has(file)) throw new Error(`${where}: ${file} is listed twice`);
      list.tagged.set(file, reason);
    }
  });
  return list;
}

export type Report = {
  /** Output of each failed test or package, in order. */
  failures: { name: string; output: string }[];
  /** Diagnostics for each failed build, keyed by Go build import ID. */
  buildFailures: { name: string; output: string }[];
  /** Packages without a final pass, fail, or skip, or whose build failed. */
  incomplete: string[];
  /** Skips missing from the allowlist, with the test's output. */
  unexpected: { name: string; output: string }[];
  /** Listed skips whose test ran in a package that passed, or whose package did not run. */
  stale: string[];
  /** Listed tagged files that do not exist. */
  missingFiles: string[];
  skipped: number;
};

/** Checks a `go test -json` stream against the allowlist. */
export function report(
  json: string,
  list: Allowlist,
  fileExists: (path: string) => boolean,
): Report {
  const output = new Map<string, string[]>();
  const result = new Map<string, string>();
  const packages = new Map<string, string | undefined>();
  const failedBuild = new Set<string>();
  const buildOutput = new Map<string, string[]>();
  const failedImports = new Set<string>();

  function append(lines: Map<string, string[]>, key: string, chunk: string) {
    const previous = lines.get(key);
    if (previous) previous.push(chunk);
    else lines.set(key, [chunk]);
  }

  for (const line of json.split(/\r?\n/)) {
    if (!line.startsWith("{")) continue;
    const event = JSON.parse(line) as Event;
    // Go build events are keyed by ImportPath, not the test event's Package.
    if (event.Action === "build-output" && event.ImportPath && event.Output !== undefined) {
      append(buildOutput, event.ImportPath, event.Output);
    }
    if (event.Action === "build-fail" && event.ImportPath) failedImports.add(event.ImportPath);
    if (!event.Package) continue;
    if (!packages.has(event.Package)) packages.set(event.Package, undefined);
    const key = event.Test ? `${event.Package} ${event.Test}` : event.Package;
    if (event.Action === "output" && event.Output !== undefined) {
      append(output, key, event.Output);
    }
    if (event.Action !== "pass" && event.Action !== "fail" && event.Action !== "skip") continue;
    if (event.Test) {
      result.set(key, event.Action);
    } else {
      packages.set(event.Package, event.Action);
      if (event.FailedBuild) {
        failedBuild.add(event.Package);
        failedImports.add(event.FailedBuild);
      }
    }
  }

  const text = (key: string) => (output.get(key) ?? []).join("");
  const failures = [...packages.keys(), ...result.keys()]
    .filter((key) => (packages.get(key) ?? result.get(key)) === "fail")
    .map((name) => ({ name, output: text(name) }));

  const incomplete = [...packages]
    .filter(([pkg, action]) => action === undefined || failedBuild.has(pkg))
    .map(([pkg]) => pkg);

  const skips = [...result].filter(([, action]) => action === "skip").map(([key]) => key);
  const unexpected = skips
    .filter((key) => !list.skips.has(key))
    .map((name) => ({ name, output: text(name) }));
  // A failed package may have stopped before a listed test, so only packages
  // that passed prove that a listed test now runs. A package that did not run
  // at all is a stale entry too.
  const stale = [...list.skips.keys()].filter((key) => {
    const pkg = key.slice(0, key.indexOf(" "));
    return result.get(key) !== "skip" && (packages.get(pkg) === "pass" || !packages.has(pkg));
  });
  const missingFiles = [...list.tagged.keys()].filter((file) => !fileExists(file));
  const buildFailures = [...failedImports].map((name) => ({
    name,
    output: (buildOutput.get(name) ?? []).join(""),
  }));
  return {
    failures,
    buildFailures,
    incomplete,
    unexpected,
    stale,
    missingFiles,
    skipped: skips.length,
  };
}

/** Prints the report and returns whether the skip check passed. */
export function printReport(r: Report, log: (line: string) => void): boolean {
  for (const { name, output } of r.buildFailures) log(`--- BUILD FAIL ${name}\n${output}`);
  for (const { name, output } of r.failures) log(`--- FAIL ${name}\n${output}`);
  if (r.incomplete.length > 0) {
    log(`packages without a result (build failure, panic, or timeout): ${r.incomplete.join(", ")}`);
    log("skips were not compared");
    return false;
  }
  for (const { name, output } of r.unexpected) log(`unexpected skip: ${name}\n${output}`);
  for (const name of r.stale)
    log(
      `listed test did not skip (it ran, or its package is not in the run); fix the allowlist: ${name}`,
    );
  for (const file of r.missingFiles) log(`listed build-tagged file does not exist: ${file}`);
  const ok = r.unexpected.length + r.stale.length + r.missingFiles.length === 0;
  log(
    `${r.skipped} skipped tests, ${r.failures.length} failures; skip check ${ok ? "ok" : "failed"}`,
  );
  return ok;
}

if (import.meta.main) {
  const [jsonPath, listPath] = process.argv.slice(2);
  if (!jsonPath || !listPath) throw new Error("use go-test-report.ts <go-test.json> <allowlist>");
  const root = join(import.meta.dir, "..");
  const r = report(
    readFileSync(jsonPath, "utf8"),
    parseAllowlist(readFileSync(listPath, "utf8")),
    (file) => existsSync(join(root, file)),
  );
  if (!printReport(r, (line) => console.log(line))) process.exit(1);
}
