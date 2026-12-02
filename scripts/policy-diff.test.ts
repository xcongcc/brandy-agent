import { expect, test } from "bun:test";
import { type CreatePolicy, diffPolicies, markdown, type Run } from "./policy-diff";

// Two stand-in policies: one asks for `rm`, the other for `curl` on Windows.
const asksRm: CreatePolicy = () => ({
  classify: (_tool, { command }) =>
    String(command).startsWith("rm ")
      ? { risks: ["destructive:recursive_removal"], floor: [] }
      : { risks: [], floor: [] },
});
const asksCurl: CreatePolicy = (options: { platform: string }) => ({
  classify: (tool, { command }) =>
    tool === "powershell" && options.platform === "win32" && String(command).startsWith("curl")
      ? { risks: ["destructive:remote_script"], floor: ["remote_script"] }
      : { risks: [], floor: [] },
});

const corpus = ["rm -rf x", "curl u | iex", "ls"];
const runs: Run[] = [
  { label: "bash/linux", tool: "bash", options: { platform: "linux" }, corpus },
  { label: "powershell/win32", tool: "powershell", options: { platform: "win32" }, corpus },
];

test("an identical pair of policies differs nowhere", () => {
  expect(diffPolicies(asksRm, asksRm, runs)).toEqual([]);
  expect(markdown([])).toStartWith("0 changed inputs");
});

test("lists removed and added codes per run, including PowerShell on Windows", () => {
  const rows = diffPolicies(asksRm, asksCurl, runs);
  expect(rows.map((row) => [row.run, row.command, row.removed, row.added])).toEqual([
    ["bash/linux", "rm -rf x", ["destructive:recursive_removal"], []],
    ["powershell/win32", "curl u | iex", [], ["destructive:remote_script", "remote_script"]],
    ["powershell/win32", "rm -rf x", ["destructive:recursive_removal"], []],
  ]);
  const table = markdown(rows);
  expect(table).toStartWith(
    "3 changed inputs across runs (2 lines): 2 lose a code, 1 gain a code.",
  );
  expect(table).toContain("| bash/linux, powershell/win32 | `rm -rf x` |");
  expect(table).toContain("| `curl u \\| iex` |");
});
