// Static checks on .github/workflows: every action is pinned to a commit,
// a release runs the full CI before anything is built, and the update key
// reaches only the packaging step of a job that runs no npm code.
// docs-dev/release.md describes the layout these checks protect.
import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

type Step = {
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
};
type Job = {
  uses?: string;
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
  if (!needsOf(upload).includes("build")) problems.push("release.yml: upload must need build");

  const keyCount = Object.values(texts).reduce(
    (count, text) => count + (text.match(keyRef)?.length ?? 0),
    0,
  );
  const steps = build?.steps ?? [];
  const keySteps = steps
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => JSON.stringify(step.env ?? {}).match(keyRef));
  if (
    keyCount !== 1 ||
    keySteps.length !== 1 ||
    !/scripts\/release\.sh package\b/.test(keySteps[0].step.run ?? "")
  ) {
    problems.push(
      "MYGO_UPDATER_PRIVATE_KEY must appear once, in the env of release.yml build's `release.sh package` step",
    );
  }

  for (const step of steps) {
    if (step.run && npmCode.test(step.run)) {
      problems.push(`release.yml: build runs npm code: ${step.run.trim().split("\n")[0]}`);
    }
  }
  const setupGo = steps.find((step) => step.uses?.startsWith("actions/setup-go@"));
  if (setupGo?.with?.cache !== false) {
    problems.push("release.yml: build must set up Go with cache: false");
  }
  const setupBun = steps.find((step) => step.uses?.startsWith("oven-sh/setup-bun@"));
  if (setupBun?.with?.["no-cache"] !== true) {
    problems.push("release.yml: build must set up Bun with no-cache: true");
  }
  const guard = steps.findIndex((step) => /\bmkdir node_modules\b/.test(step.run ?? ""));
  if (guard < 0 || keySteps.length === 0 || guard > keySteps[0].index) {
    problems.push("release.yml: build must create an empty node_modules before the key step");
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

/** release.yml with one exact edit; fails if the text to replace is gone. */
function editRelease(from: string, to: string): Record<string, string> {
  const text = files["release.yml"];
  expect(text).toContain(from);
  return { ...files, "release.yml": text.replace(from, to) };
}

const keyLine = "MYGO_UPDATER_PRIVATE_KEY: ${{ secrets.MYGO_UPDATER_PRIVATE_KEY }}";

test.each([
  {
    name: "the key on a second step",
    edit: [
      "        run: bun scripts/release-bundles.ts stage",
      `          ${keyLine}\n        run: bun scripts/release-bundles.ts stage`,
    ],
    problem: "MYGO_UPDATER_PRIVATE_KEY must appear once",
  },
  {
    name: "a package install in build",
    edit: [
      "      - name: Disable package installs",
      "      - run: bun install --frozen-lockfile\n      - name: Disable package installs",
    ],
    problem: "build runs npm code: bun install",
  },
  {
    name: "a tag-pinned action",
    edit: [
      "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2\n        with:\n          name: brandy-web",
      "actions/download-artifact@v8\n        with:\n          name: brandy-web",
    ],
    problem: "actions/download-artifact@v8 is not pinned",
  },
  {
    name: "a restored Go cache in build",
    edit: ["cache: false", "cache: true"],
    problem: "build must set up Go with cache: false",
  },
  {
    name: "build no longer waiting for the CI checks",
    edit: ["needs: [quality, web]", "needs: [web]"],
    problem: "build must need quality",
  },
])("rejects $name", ({ edit: [from, to], problem }) => {
  const problems = workflowProblems(editRelease(from, to));
  expect(problems.some((line) => line.includes(problem))).toBe(true);
});
