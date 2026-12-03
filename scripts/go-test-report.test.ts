import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAllowlist, printReport, report } from "./go-test-report";

const ev = (e: Record<string, string>) => JSON.stringify(e);
const out = (pkg: string, t: string, text: string) =>
  ev({ Action: "output", Package: pkg, Test: t, Output: text });

const list = parseAllowlist(`
# comment
[skipped tests]
m/a  TestMode  POSIX mode bits
m/a  TestFind/objects that is a file  no search bit

[build-tagged files]
m/a/fifo_test.go  no FIFOs
`);

const passing = [
  ev({ Action: "run", Package: "m/a", Test: "TestMode" }),
  out("m/a", "TestMode", "    a_test.go:9: windows has no mode bits\n"),
  ev({ Action: "skip", Package: "m/a", Test: "TestMode" }),
  ev({ Action: "skip", Package: "m/a", Test: "TestFind/objects_that_is_a_file" }),
  ev({ Action: "pass", Package: "m/a", Test: "TestFind" }),
  ev({ Action: "pass", Package: "m/a", Test: "TestOther" }),
  ev({ Action: "pass", Package: "m/a" }),
  ev({ Action: "skip", Package: "m/empty" }),
];

const exists = (file: string) => file === "m/a/fifo_test.go";

test("parses both sections and stores subtests as go test prints them", () => {
  expect([...list.skips]).toEqual([
    ["m/a TestMode", "POSIX mode bits"],
    ["m/a TestFind/objects_that_is_a_file", "no search bit"],
  ]);
  expect([...list.tagged]).toEqual([["m/a/fifo_test.go", "no FIFOs"]]);
});

test("rejects malformed allowlists", () => {
  expect(() => parseAllowlist("m/a TestX  reason")).toThrow("before a section");
  expect(() => parseAllowlist("[other]")).toThrow("unknown section");
  expect(() => parseAllowlist("[skipped tests]\nm/a TestX")).toThrow("want");
  expect(() => parseAllowlist("[skipped tests]\nm/a TestX  r\nm/a TestX  r")).toThrow("twice");
});

test("passes when the skips equal the allowlist", () => {
  const r = report(passing.join("\n"), list, exists);
  expect(r).toEqual({
    failures: [],
    buildFailures: [],
    incomplete: [],
    unexpected: [],
    stale: [],
    missingFiles: [],
    skipped: 2,
  });
  const lines: string[] = [];
  expect(printReport(r, (line) => lines.push(line))).toBe(true);
});

test("ignores package-level skips", () => {
  const r = report(passing.join("\n"), list, exists);
  expect(r.unexpected).toEqual([]);
});

test("fails on a skip that is not listed, with its output", () => {
  const json = [
    ...passing,
    ev({ Action: "run", Package: "m/b", Test: "TestNew" }),
    out("m/b", "TestNew", "    b_test.go:3: symlinks not supported\n"),
    ev({ Action: "skip", Package: "m/b", Test: "TestNew" }),
    ev({ Action: "pass", Package: "m/b" }),
  ].join("\n");
  const r = report(json, list, exists);
  expect(r.unexpected).toEqual([
    { name: "m/b TestNew", output: "    b_test.go:3: symlinks not supported\n" },
  ]);
  expect(printReport(r, () => {})).toBe(false);
});

test("fails on a listed test that now runs in a passing package", () => {
  const json = passing.map((line) =>
    line.replace(
      '"skip","Package":"m/a","Test":"TestMode"',
      '"pass","Package":"m/a","Test":"TestMode"',
    ),
  );
  const r = report(json.join("\n"), list, exists);
  expect(r.stale).toEqual(["m/a TestMode"]);
  expect(printReport(r, () => {})).toBe(false);
});

test("fails on a listed test in a package that did not run", () => {
  const extra = parseAllowlist("[skipped tests]\nm/gone  TestX  reason");
  expect(report(passing.join("\n"), extra, exists).stale).toEqual(["m/gone TestX"]);
});

test("does not call a listed skip stale when its package failed", () => {
  const json = [
    ev({ Action: "skip", Package: "m/a", Test: "TestFind/objects_that_is_a_file" }),
    out("m/a", "TestBroken", "panic: boom\n"),
    ev({ Action: "fail", Package: "m/a", Test: "TestBroken" }),
    ev({ Action: "fail", Package: "m/a" }),
  ].join("\n");
  const r = report(json, list, exists);
  expect(r.stale).toEqual([]);
  expect(r.failures).toEqual([
    { name: "m/a", output: "" },
    { name: "m/a TestBroken", output: "panic: boom\n" },
  ]);
  expect(printReport(r, () => {})).toBe(true);
});

test("does not compare skips when a package has no result or failed to build", () => {
  const cut = report(passing.slice(0, 3).join("\n"), list, exists);
  expect(cut.incomplete).toEqual(["m/a"]);
  const build = report(
    [...passing, ev({ Action: "fail", Package: "m/c", FailedBuild: "m/c.test" })].join("\n"),
    list,
    exists,
  );
  expect(build.incomplete).toEqual(["m/c"]);
  const lines: string[] = [];
  expect(printReport(build, (line) => lines.push(line))).toBe(false);
  expect(lines.join("\n")).toContain("skips were not compared");
});

test("prints only failed builds' diagnostics using their Go import IDs", () => {
  const json = [
    ...passing,
    ev({
      Action: "build-output",
      ImportPath: "m/shared",
      Output: "shared.go:7: undefined: name\n",
    }),
    ev({ Action: "build-output", ImportPath: "m/a.test", Output: "successful build warning\n" }),
    ev({ Action: "build-output", ImportPath: "m/shared", Output: "second diagnostic\n" }),
    ev({ Action: "build-fail", ImportPath: "m/shared" }),
    ev({ Action: "fail", Package: "m/b", FailedBuild: "m/shared" }),
    ev({ Action: "fail", Package: "m/c", FailedBuild: "m/shared" }),
  ].join("\n");
  const lines: string[] = [];
  expect(printReport(report(json, list, exists), (line) => lines.push(line))).toBe(false);
  expect(lines.filter((line) => line.startsWith("--- BUILD FAIL"))).toEqual([
    "--- BUILD FAIL m/shared\nshared.go:7: undefined: name\nsecond diagnostic\n",
  ]);
  expect(lines.join("\n")).not.toContain("successful build warning");
});

test("prints build output named by a package's FailedBuild event", () => {
  const json = [
    ...passing,
    ev({ Action: "build-output", ImportPath: "m/b.test", Output: "link: undefined symbol\n" }),
    ev({ Action: "fail", Package: "m/b", FailedBuild: "m/b.test" }),
  ].join("\n");
  const lines: string[] = [];
  expect(printReport(report(json, list, exists), (line) => lines.push(line))).toBe(false);
  expect(lines).toContain("--- BUILD FAIL m/b.test\nlink: undefined symbol\n");
  expect(lines).toContain("skips were not compared");
});

test("fails when a listed build-tagged file does not exist", () => {
  const r = report(passing.join("\n"), list, () => false);
  expect(r.missingFiles).toEqual(["m/a/fifo_test.go"]);
  expect(printReport(r, () => {})).toBe(false);
});

test("the Windows allowlist parses and its tagged files exist", () => {
  const root = join(import.meta.dir, "..");
  const windows = parseAllowlist(
    readFileSync(join(import.meta.dir, "go-skips-windows.txt"), "utf8"),
  );
  expect(windows.skips.size).toBeGreaterThan(0);
  for (const file of windows.tagged.keys()) {
    expect(Bun.file(join(root, file)).size).toBeGreaterThan(0);
  }
});
