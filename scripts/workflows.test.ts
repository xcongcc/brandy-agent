// Static checks on .github/workflows: every action is pinned to a commit,
// a release runs the full CI before anything is built, the update key
// reaches only the packaging step of a job that runs no npm code, and CI
// packages with a disposable key that a release cannot pick up.
// docs-dev/release.md describes the layout these checks protect.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Step = {
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
};
type Job = {
  uses?: string;
  with?: Record<string, unknown>;
  needs?: string | string[];
  secrets?: unknown;
  permissions?: unknown;
  steps?: Step[];
};
type Workflow = { on?: Record<string, unknown>; permissions?: unknown; jobs: Record<string, Job> };

const dir = join(import.meta.dir, "../.github/workflows");
const files: Record<string, string> = Object.fromEntries(
  readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => [name, readFileSync(join(dir, name), "utf8")]),
);

const keyRef = /secrets\.MYGO_UPDATER_PRIVATE_KEY\b/g;
const npmCode = /\bbun (install|run|x|add|update)\b|\bbunx\b|\bnpx\b|\bnpm\b|\bvp\b/;

function needsOf(job: Job | undefined): string[] {
  const needs = job?.needs ?? [];
  return typeof needs === "string" ? [needs] : needs;
}

function writesContents(permissions: unknown): boolean {
  if (permissions === "write-all") return true;
  return (
    typeof permissions === "object" &&
    permissions !== null &&
    (permissions as Record<string, unknown>).contents === "write"
  );
}

/** Returns every rule the workflow texts break; empty means they pass. */
function workflowProblems(texts: Record<string, string>): string[] {
  const problems: string[] = [];

  for (const [name, text] of Object.entries(texts)) {
    for (const line of text.split("\n")) {
      const match = /^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/.exec(line);
      if (!match) continue;
      const [, ref, rest] = match;
      if (ref.startsWith("./")) continue;
      if (!/^[\w.-]+\/[\w.-]+(\/[^@\s]+)?@[0-9a-f]{40}$/.test(ref) || !/^\s+# v\d/.test(rest)) {
        problems.push(`${name}: ${ref} is not pinned to a commit SHA with a # vX.Y.Z comment`);
      }
    }
    if (/secrets:\s*inherit|toJSON\(\s*secrets\s*\)/.test(text)) {
      problems.push(`${name}: passes all secrets`);
    }
  }

  const workflows = Object.fromEntries(
    Object.entries(texts).map(([name, text]) => [name, Bun.YAML.parse(text) as Workflow]),
  );

  const ci = workflows["ci.yml"];
  if (!ci?.on || !("workflow_call" in ci.on)) {
    problems.push("ci.yml: release.yml cannot call it without workflow_call");
  }

  const release = workflows["release.yml"];
  const jobs = release?.jobs ?? {};
  const { quality, build, upload } = jobs;
  if (quality?.uses !== "./.github/workflows/ci.yml") {
    problems.push("release.yml: quality must call ./.github/workflows/ci.yml");
  }
  if (quality?.secrets !== undefined) {
    problems.push("release.yml: quality must not receive secrets");
  }
  for (const need of ["quality", "web"]) {
    if (!needsOf(build).includes(need)) problems.push(`release.yml: build must need ${need}`);
  }
  for (const need of ["build", "install"]) {
    if (!needsOf(upload).includes(need)) problems.push(`release.yml: upload must need ${need}`);
  }
  const installWorkflow = "./.github/workflows/install.yml";
  const install = jobs.install;
  if (install?.uses !== installWorkflow || install.with?.["artifact-prefix"] !== "brandy-release") {
    problems.push("release.yml: install must call install.yml on the brandy-release packages");
  }
  if (!needsOf(install).includes("build")) problems.push("release.yml: install must need build");
  const ciInstall = Object.values(ci?.jobs ?? {}).find((job) => job.uses === installWorkflow);
  if (!ciInstall || !needsOf(ciInstall).includes("package")) {
    problems.push("ci.yml: must install the CI packages with install.yml after package");
  }
  for (const [name, workflow] of Object.entries(workflows)) {
    for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
      if (job.uses === installWorkflow && job.secrets !== undefined) {
        problems.push(`${name}: ${jobName} must not pass secrets to install.yml`);
      }
    }
  }
  if (/\bsecrets\./.test(texts["install.yml"] ?? "")) {
    problems.push("install.yml: must use no secrets");
  }
  const assembly = (upload?.steps ?? []).find((step) =>
    /scripts\/release\.sh upload\b/.test(step.run ?? ""),
  );
  if (
    assembly?.env?.BRANDY_AGENT_UPDATE_PUBLIC_KEY !== "${{ vars.BRANDY_AGENT_UPDATE_PUBLIC_KEY }}"
  ) {
    problems.push(
      "release.yml: upload must assemble with BRANDY_AGENT_UPDATE_PUBLIC_KEY from vars, so CI-signed packages are refused",
    );
  }

  // Every caller of package.yml: the release build with the release key,
  // everything else with a disposable key and no secrets.
  const packageWorkflow = "./.github/workflows/package.yml";
  if (build?.uses !== packageWorkflow)
    problems.push(`release.yml: build must call ${packageWorkflow}`);
  let ciPackages = 0;
  for (const [name, workflow] of Object.entries(workflows)) {
    for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
      if (job.uses !== packageWorkflow) continue;
      const signing = job.with?.signing;
      if (name === "release.yml" && jobName === "build") {
        if (signing !== "release")
          problems.push("release.yml: build must sign with signing: release");
        const secrets = JSON.stringify(job.secrets ?? {});
        if (
          secrets !==
          JSON.stringify({ MYGO_UPDATER_PRIVATE_KEY: "${{ secrets.MYGO_UPDATER_PRIVATE_KEY }}" })
        ) {
          problems.push(
            "release.yml: build must receive MYGO_UPDATER_PRIVATE_KEY by name and nothing else",
          );
        }
      } else {
        if (signing !== "disposable") {
          problems.push(`${name}: ${jobName} must call package.yml with signing: disposable`);
        }
        if (job.secrets !== undefined)
          problems.push(`${name}: ${jobName} must not pass secrets to package.yml`);
        if (name === "ci.yml") ciPackages++;
      }
    }
  }
  if (ciPackages === 0) problems.push("ci.yml: must build the packages with package.yml");

  const pkg = workflows["package.yml"];
  if (!pkg?.on || Object.keys(pkg.on).join() !== "workflow_call") {
    problems.push("package.yml: must run only as a called workflow");
  }
  if (/secrets\.(?!MYGO_UPDATER_PRIVATE_KEY\b)/.test(texts["package.yml"] ?? "")) {
    problems.push("package.yml: must use no secret but MYGO_UPDATER_PRIVATE_KEY");
  }
  const pkgJobs = Object.values(pkg?.jobs ?? {});
  if (pkgJobs.length !== 1) problems.push("package.yml: must have exactly one job");
  const steps = pkgJobs[0]?.steps ?? [];

  const keyCount = Object.values(texts).reduce(
    (count, text) => count + (text.match(keyRef)?.length ?? 0),
    0,
  );
  const keySteps = steps
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => JSON.stringify(step.env ?? {}).match(keyRef));
  if (
    keyCount !== 2 ||
    !JSON.stringify(build?.secrets ?? {}).match(keyRef) ||
    keySteps.length !== 1 ||
    !/scripts\/release\.sh package\b/.test(keySteps[0].step.run ?? "")
  ) {
    problems.push(
      "MYGO_UPDATER_PRIVATE_KEY must appear twice: release.yml build's secrets and the env of package.yml's `release.sh package` step",
    );
  }
  if (keySteps.length === 1 && /\$\{\{/.test(keySteps[0].step.run ?? "")) {
    problems.push("package.yml: the key step's script must take inputs from env, not ${{ }}");
  }

  const keygen = steps.findIndex((step) => /scripts\/update-keygen\.sh\b/.test(step.run ?? ""));
  if (keygen < 0 || steps[keygen].if !== "inputs.signing == 'disposable'") {
    problems.push(
      "package.yml: the disposable key step must run only if inputs.signing == 'disposable'",
    );
  }
  if (keygen >= 0 && keySteps.length > 0 && keygen > keySteps[0].index) {
    problems.push("package.yml: the disposable key must exist before the key step");
  }

  for (const step of steps) {
    if (step.run && npmCode.test(step.run)) {
      problems.push(`package.yml: package runs npm code: ${step.run.trim().split("\n")[0]}`);
    }
  }
  const setupGo = steps.find((step) => step.uses?.startsWith("actions/setup-go@"));
  if (setupGo?.with?.cache !== false) {
    problems.push("package.yml: package must set up Go with cache: false");
  }
  const setupBun = steps.find((step) => step.uses?.startsWith("oven-sh/setup-bun@"));
  if (setupBun?.with?.["no-cache"] !== true) {
    problems.push("package.yml: package must set up Bun with no-cache: true");
  }
  const guard = steps.findIndex((step) => /\bmkdir node_modules\b/.test(step.run ?? ""));
  if (guard < 0 || keySteps.length === 0 || guard > keySteps[0].index) {
    problems.push("package.yml: package must create an empty node_modules before the key step");
  }

  for (const [name, workflow] of Object.entries(workflows)) {
    if (writesContents(workflow.permissions)) {
      problems.push(`${name}: workflow-level contents: write`);
    }
    for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
      if (writesContents(job.permissions) && !(name === "release.yml" && jobName === "upload")) {
        problems.push(`${name}: job ${jobName} has contents: write`);
      }
    }
  }

  return problems;
}

test("the workflows pin actions, gate the release, and isolate the update key", () => {
  expect(workflowProblems(files)).toEqual([]);
});

/** The workflows with one exact edit to one file; fails if the text to replace is gone. */
function edit(file: string, from: string, to: string): Record<string, string> {
  const text = files[file];
  expect(text).toContain(from);
  return { ...files, [file]: text.replace(from, to) };
}

const keyLine = "MYGO_UPDATER_PRIVATE_KEY: ${{ secrets.MYGO_UPDATER_PRIVATE_KEY }}";

test.each([
  {
    name: "the key on a second step",
    file: "package.yml",
    edit: [
      "        run: bun scripts/release-bundles.ts stage",
      `          ${keyLine}\n        run: bun scripts/release-bundles.ts stage`,
    ],
    problem: "MYGO_UPDATER_PRIVATE_KEY must appear twice",
  },
  {
    name: "a package install in the package job",
    file: "package.yml",
    edit: [
      "      - name: Disable package installs",
      "      - run: bun install --frozen-lockfile\n      - name: Disable package installs",
    ],
    problem: "package runs npm code: bun install",
  },
  {
    name: "a tag-pinned action",
    file: "release.yml",
    edit: [
      "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2\n        with:\n          pattern",
      "actions/download-artifact@v8\n        with:\n          pattern",
    ],
    problem: "actions/download-artifact@v8 is not pinned",
  },
  {
    name: "a restored Go cache in the package job",
    file: "package.yml",
    edit: ["cache: false", "cache: true"],
    problem: "package must set up Go with cache: false",
  },
  {
    name: "build no longer waiting for the CI checks",
    file: "release.yml",
    edit: ["needs: [guard, quality, web]", "needs: [guard, web]"],
    problem: "build must need quality",
  },
  {
    name: "a disposable key made in a release",
    file: "package.yml",
    edit: ["if: inputs.signing == 'disposable'", "if: always()"],
    problem: "the disposable key step must run only if inputs.signing == 'disposable'",
  },
  {
    name: "CI signing as a release",
    file: "ci.yml",
    edit: ["signing: disposable", "signing: release"],
    problem: "ci.yml: package must call package.yml with signing: disposable",
  },
  {
    name: "CI passing a secret to the package job",
    file: "ci.yml",
    edit: [
      '      retention-days: "3"',
      `      retention-days: "3"\n    secrets:\n      ${keyLine}`,
    ],
    problem: "ci.yml: package must not pass secrets to package.yml",
  },
  {
    name: "the release built with the disposable key",
    file: "release.yml",
    edit: ["signing: release", "signing: disposable"],
    problem: "release.yml: build must sign with signing: release",
  },
  {
    name: "upload without the release public key",
    file: "release.yml",
    edit: [
      "          BRANDY_AGENT_UPDATE_PUBLIC_KEY: ${{ vars.BRANDY_AGENT_UPDATE_PUBLIC_KEY }}\n        run: |\n          : ",
      "        run: |\n          : ",
    ],
    problem: "upload must assemble with BRANDY_AGENT_UPDATE_PUBLIC_KEY from vars",
  },
  {
    name: "upload no longer waiting for the install checks",
    file: "release.yml",
    edit: ["needs: [build, install]", "needs: [build]"],
    problem: "upload must need install",
  },
  {
    name: "a secret in install.yml",
    file: "install.yml",
    edit: [
      "          VERSION: ${{ inputs.version }}\n          ARCH: ${{ matrix.arch }}\n        run: sh scripts/install-check.sh deb",
      `          ${keyLine}\n          VERSION: \${{ inputs.version }}\n          ARCH: \${{ matrix.arch }}\n        run: sh scripts/install-check.sh deb`,
    ],
    problem: "install.yml: must use no secrets",
  },
])("rejects $name", ({ file, edit: [from, to], problem }) => {
  const problems = workflowProblems(edit(file, from, to));
  expect(problems.some((line) => line.includes(problem))).toBe(true);
});

/**
 * Runs package.yml's key step script as the runner would (bash -e), from a
 * directory whose scripts/release.sh only reports that it ran.
 */
function runKeyStep(env: Record<string, string | undefined>): {
  status: number | null;
  packaged: boolean;
} {
  const pkg = Bun.YAML.parse(files["package.yml"]) as Workflow;
  const step = Object.values(pkg.jobs)[0].steps?.find((s) =>
    JSON.stringify(s.env ?? {}).match(keyRef),
  );
  if (!step?.run) throw new Error("package.yml has no key step");
  const root = mkdtempSync(join(tmpdir(), "brandy-key-step-"));
  try {
    mkdirSync(join(root, "scripts"));
    writeFileSync(join(root, "scripts/release.sh"), "#!/bin/sh\necho packaged\n");
    chmodSync(join(root, "scripts/release.sh"), 0o755);
    const result = spawnSync("bash", ["-e", "-c", step.run], {
      cwd: root,
      env: { PATH: process.env.PATH ?? "", PLATFORM: "linux/amd64", ...env },
    });
    if (result.error) {
      throw new Error(
        "code" in result.error && result.error.code === "ETIMEDOUT"
          ? "Fixture subprocess timed out"
          : "Fixture subprocess failed",
      );
    }
    if (result.signal !== null || result.status === null) {
      throw new Error("Fixture subprocess did not exit normally");
    }
    return { status: result.status, packaged: result.stdout.toString().includes("packaged") };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test.each([
  {
    name: "a release with the release key",
    env: { SIGNING: "release", MYGO_UPDATER_PRIVATE_KEY: "k", BRANDY_AGENT_UPDATE_PUBLIC_KEY: "p" },
    packaged: true,
  },
  {
    name: "a release with a key file present",
    env: {
      SIGNING: "release",
      MYGO_UPDATER_PRIVATE_KEY: "k",
      MYGO_UPDATER_PRIVATE_KEY_FILE: "/tmp/disposable.key",
      BRANDY_AGENT_UPDATE_PUBLIC_KEY: "p",
    },
    packaged: false,
  },
  {
    name: "a release without the key",
    env: { SIGNING: "release", MYGO_UPDATER_PRIVATE_KEY: "", BRANDY_AGENT_UPDATE_PUBLIC_KEY: "p" },
    packaged: false,
  },
  {
    name: "a disposable build with its key file",
    env: {
      SIGNING: "disposable",
      MYGO_UPDATER_PRIVATE_KEY: "",
      MYGO_UPDATER_PRIVATE_KEY_FILE: "/tmp/disposable.key",
      BRANDY_AGENT_UPDATE_PUBLIC_KEY: "p",
    },
    packaged: true,
  },
  {
    name: "a disposable build given the release key",
    env: {
      SIGNING: "disposable",
      MYGO_UPDATER_PRIVATE_KEY: "k",
      MYGO_UPDATER_PRIVATE_KEY_FILE: "/tmp/disposable.key",
      BRANDY_AGENT_UPDATE_PUBLIC_KEY: "p",
    },
    packaged: false,
  },
  {
    name: "an unknown signing mode",
    env: { SIGNING: "none", BRANDY_AGENT_UPDATE_PUBLIC_KEY: "p" },
    packaged: false,
  },
])("the key step with $name packages: $packaged", ({ env, packaged }) => {
  const result = runKeyStep(env);
  expect(result.packaged).toBe(packaged);
  expect(result.status === 0).toBe(packaged);
});
