import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scoped = "GHSA-w3gc-668g-rf8f";
const latestScoped = "GHSA-3924-r96c-gp9w";
const bothScoped = "GHSA-rfgr-cjwv-66j6";
const legacy = "GHSA-m6qr-m48x-3xhh";
const issue = "https://github.com/xcongcc/brandy-agent/issues/145";
const minLock = "scripts/pi-contract/min/bun.lock";
const latestLock = "scripts/pi-contract/latest/bun.lock";
// The script launches shell and jq processes for all three platforms and lockfiles.
const scannerTimeout = 20_000;
// Leave time for fixture cleanup after the child deadline.
const testTimeout = scannerTimeout + 5_000;

function advisories(...ids: string[]) {
  return JSON.stringify({
    "test-package": ids.map((id) => ({
      url: `https://example.invalid/advisories/${id}`,
      vulnerable_versions: "<2.0.0",
      severity: "high",
    })),
  });
}

function audit({
  root = "{}",
  min = advisories(
    scoped,
    legacy,
    "GHSA-ghv9-86vm-4v8m",
    "GHSA-cf2h-pxjq-68xw",
    "GHSA-c859-jr93-m5j4",
    "GHSA-hqmv-qgp3-jx75",
    bothScoped,
  ),
  latest = advisories(latestScoped, bothScoped),
  rootExit = root === "{}" ? 0 : 1,
  go = "",
  goExit = 0,
  allow,
}: {
  root?: string;
  min?: string;
  latest?: string;
  rootExit?: number;
  go?: string;
  goExit?: number;
  allow?: string;
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "brandy-audit-"));
  try {
    for (const subdir of ["bin", "scripts/pi-contract/min", "scripts/pi-contract/latest"]) {
      mkdirSync(join(dir, subdir), { recursive: true });
    }
    copyFileSync(join(import.meta.dir, "audit.sh"), join(dir, "scripts/audit.sh"));
    const allowfile = join(dir, "scripts/audit-allow.txt");
    if (allow === undefined) copyFileSync(join(import.meta.dir, "audit-allow.txt"), allowfile);
    else writeFileSync(allowfile, allow);
    for (const [name, output, status] of [
      ["root", root, rootExit],
      ["min", min, min === "{}" ? 0 : 1],
      ["latest", latest, latest === "{}" ? 0 : 1],
      ["go", go, goExit],
    ] as const) {
      writeFileSync(join(dir, `${name}.response`), `${status}\n${output}\n`);
    }
    for (const [name, script] of Object.entries({
      go: `test "$1" = install
mkdir -p "$GOBIN"
cp "$AUDIT_FIXTURE/bin/govulncheck" "$GOBIN/govulncheck"`,
      govulncheck: `test "$*" = '-format json ./...'
if [ "$GOOS" = windows ]; then
  respond "$AUDIT_FIXTURE/go.response"
fi`,
      bun: `test "$*" = 'audit --json'
case "$PWD" in
  */scripts/pi-contract/min) scope=min ;;
  */scripts/pi-contract/latest) scope=latest ;;
  *) scope=root ;;
esac
respond "$AUDIT_FIXTURE/$scope.response"`,
    })) {
      writeFileSync(
        join(dir, "bin", name),
        `#!/bin/sh
set -eu
respond() {
  {
    IFS= read -r status
    IFS= read -r output
  } <"$1"
  printf '%s\\n' "$output"
  exit "$status"
}
${script}
`,
        { mode: 0o700 },
      );
    }
    const result = spawnSync("sh", ["scripts/audit.sh"], {
      cwd: dir,
      env: {
        ...process.env,
        AUDIT_FIXTURE: dir,
        TMPDIR: dir,
        PATH: `${join(dir, "bin")}:${process.env.PATH}`,
        GITHUB_ACTIONS: "true",
        GITHUB_REPOSITORY: "xcongcc/brandy-agent",
      },
      encoding: "utf8",
      timeout: scannerTimeout,
    });
    const output = result.stdout + result.stderr;
    if (result.error)
      throw new Error(`${result.error.message}\n${output}`, { cause: result.error });
    if (result.signal) throw new Error(`audit terminated with ${result.signal}\n${output}`);
    return { status: result.status, output };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test(
  "warns for each acknowledged fixture without changing ID-only entries",
  () => {
    const { status, output } = audit({ root: advisories(legacy) });
    expect(status).toBe(0);
    expect(output).toContain(`::warning::acknowledged ${scoped} ${minLock} ${issue}`);
    expect(output).toContain(`::warning::acknowledged ${latestScoped} ${latestLock} ${issue}`);
    expect(output).toContain(`::warning::acknowledged ${bothScoped} ${minLock} ${issue}`);
    expect(output).toContain(`::warning::acknowledged ${bothScoped} ${latestLock} ${issue}`);
    expect(output.split(`::warning::acknowledged ${legacy} ${issue}`).length - 1).toBe(1);
    expect(output).toContain("== ok");
  },
  testTimeout,
);

test(
  "the root lockfile still fails for the fixture-scoped advisory",
  () => {
    const { status, output } = audit({ root: advisories(scoped) });
    expect(status).toBe(1);
    expect(output).toContain(
      `${scoped}\ttest-package <2.0.0 high https://example.invalid/advisories/${scoped} (./bun.lock)`,
    );
  },
  testTimeout,
);

test(
  "an entry goes stale when its own fixture stops reporting the advisory",
  () => {
    const { status, output } = audit({
      min: advisories(scoped),
      latest: "{}",
      allow: [
        `${scoped} ${minLock} ${issue} reason`,
        `${scoped} ${latestLock} ${issue} reason`,
      ].join("\n"),
    });
    expect(status).toBe(1);
    expect(output).toContain(`::warning::acknowledged ${scoped} ${minLock} ${issue}`);
    expect(output).toContain(`${scoped} ${latestLock} is no longer reported`);
    expect(output).not.toContain(`::warning::acknowledged ${scoped} ${latestLock}`);
  },
  testTimeout,
);

test.each([
  `${scoped} scripts/pi-contract/*/bun.lock ${issue} reason`,
  `${scoped} ${minLock} reason`,
])(
  "rejects invalid allow entry: %s",
  (allow) => {
    const { status, output } = audit({ allow });
    expect(status).toBe(1);
    expect(output).toContain("each entry in scripts/audit-allow.txt needs:");
  },
  testTimeout,
);

const goID = "GO-2000-0001";
const goFinding = JSON.stringify({
  finding: { osv: goID, trace: [{ function: "Example", module: "example.invalid" }] },
});

test(
  "unacknowledged Go symbol findings still fail",
  () => {
    const { status, output } = audit({ go: goFinding });
    expect(status).toBe(1);
    expect(output).toContain(`${goID}\texample.invalid@ fixed in none (GOOS=windows)`);
  },
  testTimeout,
);

test(
  "Go symbol findings can still be acknowledged by ID",
  () => {
    const { status, output } = audit({
      go: goFinding,
      min: "{}",
      latest: "{}",
      allow: `${goID} ${issue} reason`,
    });
    expect(status).toBe(0);
    expect(output).toContain(`::warning::acknowledged ${goID} ${issue}`);
  },
  testTimeout,
);

test.each([
  ["non-JSON output", "network unavailable", 1],
  ["empty advisory object", "{}", 1],
  ["unexpected exit code", advisories(legacy), 2],
] as const)(
  "Bun scanner fails with %s",
  (_, root, rootExit) => {
    const { status, output } = audit({ root, rootExit });
    expect(status).toBe(1);
    expect(output).toContain(`bun audit failed in . (exit ${rootExit})`);
  },
  testTimeout,
);

test(
  "govulncheck errors still fail",
  () => {
    const { status, output } = audit({ goExit: 2 });
    expect(status).toBe(2);
    expect(output).toContain("== govulncheck GOOS=windows");
    expect(output).not.toContain("== bun audit");
  },
  testTimeout,
);
