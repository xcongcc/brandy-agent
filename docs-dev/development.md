# Local development

[English](development.md) | [简体中文](development.zh.md)

## Environment

- Go 1.27.5 or newer.
- A C compiler (Xcode Command Line Tools on macOS, gcc or clang on Linux). The gate runs `go test -race`, which needs cgo; without a compiler the gate fails.
- Bun 1.4.5 (`packageManager` in `package.json`).
- A working pi for real session tests.
- macOS is the main development and runtime validation platform.

From the source checkout, install the locked dependencies:

```sh
bun install --frozen-lockfile
```

`bun install` installs the Vite+ pre-commit hook. The hook runs `./scripts/check.sh` on commit.

Vite+ is a project dependency. Do not install `vp` globally.

## Start the app

```sh
bun run dev
```

`mygo dev` starts the app window and Vite hot reload.

To debug only the Web UI:

```sh
bun run dev:web
```

Open `http://localhost:5173`. Browser mode uses mock data and a mock chat stream. It does not connect to pi.

## Commands

| Command | Purpose |
|---|---|
| `bun run dev` | App window and hot reload |
| `bun run dev:web` | Vite only |
| `bun run format` | `go fmt` and Vite+ formatting |
| `bun run check` | Full check gate |
| `bun run check:web` | Vite+ formatting, lint, and type checks |
| `bun run audit` | Known-vulnerability scan of Go and npm dependencies (needs network) |
| `bun run test` | Frontend Vitest |
| `bun run test:bridge` | bridge Bun tests |
| `bun run test:real-pi` | Real pi contract tests against the pinned floor and latest pi (needs Node 22.19+ and network; see [Testing](testing.md#real-pi-tests)) |
| `bun run test:smoke` | Browser smoke of the mock page in Google Chrome (see [Testing](testing.md#browser-smoke)) |
| `bun run build` | Build the local app |
| `bun run build:web` | Build the frontend only |
| `bun run generate` | Generate `frontend/src/mygo.ts` |
| `bun run docs:dev` | Start the user documentation site |
| `bun run docs:build` | Build the user documentation site |
| `bun run docs:preview` | Preview the user documentation site |

The full gate `scripts/check.sh` needs Go, bun, and `jq` (the release script tests use it). It runs:

1. Go format check on Git-tracked Go files.
2. Go module tidiness (`go mod tidy -diff`).
3. Go build, vet, and test. `go.mod` ignores `node_modules`, where npm packages can ship Go code.
4. Release script tests (`scripts/test-release-verify.sh`), then Bun tests for release helpers, workflows, policy diffs, Go test reports, and the audit script (`scripts/audit.test.ts`, which uses stub scanners and needs no network). CI's `frontend` job runs the release helper, workflow, and Go test report tests.
5. Bun version pin (`scripts/check-bun-version.sh` and its test, `scripts/test-bun-version.sh`).
6. Vite+ format, lint, and type checks.
7. bridge Bun tests.
8. Frontend Vitest.
9. Production frontend build.
10. User documentation build in English and Chinese.

The browser smoke (`bun run test:smoke`) is not in `scripts/check.sh` or the pre-commit hook, the one CI `frontend` step the gate leaves out: it needs Google Chrome and a free port, and adds about half a minute. CI runs it on every pull request. Run it yourself after interface changes; [Testing](testing.md#browser-smoke) has the details.

Before a commit:

```sh
bun run format
bun run check
```

Do not bypass a failed format, lint, type, or test check.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/), for example `feat(frontend): add the palette picker`.

## Dependencies

### Update PRs

Dependabot (`.github/dependabot.yml`) opens update PRs:

| Ecosystem | Cadence | Grouping |
|---|---|---|
| Go modules (`gomod`) | Weekly, Monday | One PR for all version updates, one for security updates. Indirect requirements are included. |
| npm (`bun`) | Weekly, Monday | One PR for minor and patch updates; each major update is its own PR. |
| GitHub Actions | Monthly | One PR. |

Releases younger than seven days are skipped (`cooldown`). Commit titles are `build(deps): …`, `build(deps-dev): …`, and `ci(deps): …`.

Workflows pin every action to a full commit SHA, with the version in a comment: `uses: actions/checkout@<40-hex SHA> # v7.0.1`. `scripts/workflows.test.ts` rejects a tag or branch reference. The GitHub Actions update PR changes the SHA and the comment together. To add or change an action by hand, take the SHA from `gh api repos/<owner>/<action>/git/ref/tags/<tag>`; when `.object.type` is `tag`, follow it with `gh api repos/<owner>/<action>/git/tags/<sha>` to the commit.

Review the diff and the linked upstream release notes. Wait for `CI` and `Security` to pass. A Bun group that touches UI libraries (Streamdown, KaTeX, Mermaid, Base UI, Tailwind, xterm, React) also needs the UI checks in [`AGENTS.md`](../AGENTS.md). A Go module group needs `bun run check`, plus a desktop launch when `golang.org/x/sys` or `purego` changes. When a Go module linked into the app changes version, the `frontend` and `package-macos` jobs and release builds fail with `unreviewed Go module` until its entry in `reviewedGoModules` (`scripts/release-licenses.ts`) is updated. Compare the module's license files between the two versions, update the entry, run `bun run build:web` and `bun scripts/release-licenses.ts <output>`, and record the new digest in `LICENSES/desktop-notices.sha256`. Dependabot cannot do this, so make the same update in a normal PR and close the Dependabot PR. A Bun update that changes the version of a package bundled into the frontend also changes the desktop notices, and `frontend` and `package-macos` fail with `desktop notices changed`. Compare the package's license text between the two versions, run `bun run build:web` and `bun scripts/release-licenses.ts <output>`, and record the new digest in `LICENSES/desktop-notices.sha256`. Some packages have their version pinned in `scripts/release-licenses.ts` (the CSS list, supplemental notices and license special cases); the script fails with `review CSS license for`, `review supplemental notice for` or `missing or unapproved license for` before it reaches the digest, so update that entry's version after comparing the license text. This also needs a normal PR: regenerate `bun.lock` on its branch as in steps 2 and 3 below, and close the Dependabot PR. If one update in a group breaks, comment `@dependabot ignore <dependency> <version>` or fix it in a separate PR. Add a CHANGELOG entry only when the update changes user-visible behavior.

#### Regenerate a Bun update's lockfile before merging

Dependabot may generate `bun.lock` with a different Bun version from CI. That can change unrelated entries, such as removing `libc` metadata from native Linux packages. For a Bun update that changes `package.json`:

1. Ask Dependabot to rebase with `@dependabot rebase`. Fetch the updated branch and confirm it is based on the current `origin/main`.
2. On the update branch, keep the proposed `package.json` changes. Restore only `bun.lock` from `origin/main`, then run `bun install --lockfile-only` with the [pinned Bun version](../package.json) (`packageManager`).
3. Compare `package.json` and `bun.lock` against `origin/main`. Confirm the proposed versions and their required transitive updates are present, and that unrelated entries and platform metadata are unchanged.
4. If regeneration changed the lockfile, push only the lockfile correction as the last commit on the Dependabot branch. Wait for checks on that commit before merging.

Do not push other manual changes to a Dependabot branch. After a manual lockfile commit, Dependabot no longer automatically rebases it. If it needs another update, use `@dependabot recreate` and repeat the lockfile check; recreating discards the manual commit.

A Bun update that changes only `bun.lock` (a transitive update) cannot be regenerated this way: restoring `bun.lock` from `main` would drop the update itself. Compare its `libc` and `hasInstallScript` entries with `origin/main` instead. If it keeps them, review the proposed resolution like any other update. If it drops them, close the PR. On a branch from `origin/main`, run `bun update <package> --lockfile-only --minimum-release-age=604800` with the pinned Bun. This updates the transitive package within its dependants' ranges without adding it to `package.json`, and keeps Dependabot's seven-day cooldown. A version suffix is ignored, so the result can differ from Dependabot's proposed version. Then check that only the intended packages changed.

### Manual updates

Dependabot does not cover these:

- **Go toolchain**: the `go` directive in `go.mod`. CI and the release build read it. Raise it when the security scan reports a standard library advisory.
- **Bun**: `packageManager` in `package.json`. The workflows read it through `bun-version-file`; `scripts/check-bun-version.sh` checks that the workflows and the Bun version in the README, the install guide, and this page follow it. `@types/bun` is a type dependency that Dependabot updates separately.
- **mygo**: the Go module `github.com/egoist/mygo` and the npm packages `mygo-cli` and `mygo-runtime` are released together, and Dependabot ignores all three. Upgrade them in one change, run `bun run generate`, and check the desktop window. Then run `scripts/release.sh package` in a checkout with an empty `node_modules`, as the release `build` job does ([Release workflow](release.md#release-workflow)), to confirm the release build still needs no npm package.
- **govulncheck**: the scanner version in `scripts/audit.sh`. The vulnerability database is fetched on every run.
- **The supported pi floor**: `piinfo.Min` and `scripts/pi-contract/min/package.json` change together; `TestPinnedContractVersions` fails when they differ. Regenerate `scripts/pi-contract/min/bun.lock` as below.

### Tested pi versions

`scripts/pi-contract/latest` pins the newest pi the real pi tests run against ([Testing](testing.md#real-pi-tests)). Dependabot opens a PR for each new pi 1.x there (the pi package only, majors ignored, seven-day cooldown); CI runs the real pi tests on it, and merging it records the new tested version. If its `bun.lock` is wrong, or it brings transitive packages younger than seven days, regenerate the lockfile on the PR branch with the pinned Bun and push the result before merging:

```sh
cd scripts/pi-contract/latest
rm bun.lock
bun install --minimum-release-age=604800 --ignore-scripts
```

To add a tested version by hand, change the pin and regenerate the lockfile the same way. Bun skips the lifecycle scripts of pi's dependencies; pi does not need them.

`overrides.katex` in `package.json` is `$katex`, so it follows the direct `katex` dependency and the lockfile keeps one KaTeX version. `overrides.parse5` is `^8.1.1` because `unhead` 2, which Rspress uses for the documentation site, asks for parse5 7, and no parse5 7 release fixes GHSA-wp8c-jm64-5g84. Remove it when Rspress depends on an `unhead` that no longer needs parse5 7.

### Security scan

`bun run audit` (`scripts/audit.sh`) needs network access, Go, bun, and `jq`; it does not need `node_modules`. It runs govulncheck for GOOS `linux`, `darwin`, and `windows`, and `bun audit` on all dependencies: the root `bun.lock` and the two in `scripts/pi-contract`, which CI installs for the real pi tests. It fails on:

- an unacknowledged govulncheck finding at symbol level (the code calls the vulnerable function) on any of the three GOOS. Module- and package-level findings are not reported; Dependabot proposes those updates;
- any unacknowledged `bun audit` advisory;
- an invalid or stale entry in `scripts/audit-allow.txt`.

The scan is not part of `scripts/check.sh` or the pre-commit hook, because it depends on the network and on a live database. `.github/workflows/security.yml` runs it on PRs that change `go.mod`, `go.sum`, `package.json`, `bun.lock`, `scripts/pi-contract/`, or the scan itself, on every push to `main`, weekly on Monday at 01:23 UTC, and on demand. When the `Security` workflow runs on a PR, wait for it to pass before merging. This is a project rule, not a required GitHub status check. A new advisory shows up on `main` and in the weekly run; fix it (usually a Dependabot security PR or `bun audit fix`) or acknowledge it. GitHub sends scheduled-run failure notifications to the user who last changed the cron line. A network error fails the run; re-run it.

Acknowledge an advisory only when it cannot be fixed yet. For a fixture-only advisory, add one row per affected lockfile to `scripts/audit-allow.txt`:

```text
<GHSA-… id> <exact fixture lockfile> https://github.com/<owner>/brandy-agent/issues/<n> <reason>
```

The scope must be `scripts/pi-contract/min/bun.lock` or `scripts/pi-contract/latest/bun.lock`. A scoped row matches only that advisory ID in that lockfile. An existing row without a scope matches its ID across all sources, including the root lockfile and Go scan. Every row needs a tracking issue and a reason. The scan prints each matching row (as a warning in Actions). Remove a scoped row when its lockfile stops reporting the advisory. Remove an ID-only row when all sources stop reporting the advisory.

## Development environment variables

These variables are for development and debugging:

| Variable | Purpose |
|---|---|
| `BRANDY_AGENT_PI` | Explicit pi executable. Also works in normal startup |
| `BRANDY_AGENT_OPEN` | Open a project at startup in development mode |
| `BRANDY_AGENT_OPEN_SESSION` | Open a session file at startup in development mode |
| `BRANDY_AGENT_DEV_PROMPT` | Send a prompt after the deep-linked session opens |
| `BRANDY_AGENT_GUARD_OVERRIDE` | Force the approval gate for new sessions: `on` or `off` |
| `BRANDY_AGENT_INTEGRATION` | Set to `1` to run the real pi tests |

Except for `BRANDY_AGENT_PI` and the test variable, these variables work only in development mode. Do not put them in the user guide.

## Change a Go service

Exported Go methods are bound to the page.

To add a method:

1. Add an exported method to the service struct.
2. Run `bun run generate`.
3. Add the wrapper you need in `frontend/src/lib/api.ts`.
4. Run the type check and tests.

Rules:

- Every exported method becomes an IPC method that the renderer can call.
- Do not export a method for tests or internal use.
- Validate parameters from the page as untrusted input.
- Check workspace boundaries and symlinks for path parameters.
- Add context to errors. Do not return a zero value silently.
- Check the workspace boundary and symlinks for path parameters.

`frontend/src/mygo.ts` is generated. Do not edit it by hand.

## Change settings

The settings structure is in `internal/settings/settings.go`.

To add a user setting:

1. Add a field to `Settings`.
2. Add the default in `Defaults`.
3. Add validation or migration in `merge`.
4. Add a nullable field to `app.Preferences`.
5. Apply the field in `SetPreferences`.
6. Add a control to the section's component in `frontend/src/components/settings/`, and its search keywords to `settings/sections.ts`.
7. If the setting changes style, apply a CSS variable or attribute in `app/use-app-boot.ts`.
8. Run `bun run generate`.
9. Add load and migration tests.

Define the default when the field is missing. When a boolean cannot tell "unset" from `false`, use a schema version migration.

The current version is `settings.Version`. Version 1 files have no `sendOnEnter`; brandy keeps it `true`. Version 2 files have no `palette`; brandy keeps the Amber default. Files before version 6 have no `autoTitle`; brandy turns it on.

## Change the bridge

The bridge source is in `internal/bridge/bridge.ts`.

1. Change the source.
2. Increase `Version` in `internal/bridge/bridge.go`.
3. Run the bridge tests.
4. Test the commands with real pi.

`Ensure` writes a new file and deletes old `brandy-agent-bridge-*` files. If the version does not change, an old file can be reused.

The bridge registers only `brandy-agent-*` names. Do not register a common tool or command name.

## Change the frontend API

`frontend/src/lib/api.ts` is the wrapper between the page and IPC.

- Browser mode uses mock data.
- Mock data must load only in development builds.
- Guard every mock branch with `import.meta.env.DEV` or `MOCK`.
- A production build must not contain mock data.

Use `t()` for user-visible text. Add the Chinese key in `frontend/src/lib/i18n.ts`. Do not call `t()` at module scope. Call it during render.

- `t()` takes a `MessageKey`, the English strings that have a Chinese entry. A string without one is a type error, so `bun run check:web` reports a missing translation.
- A value from pi or Go (a thinking level, a resource source, a session entry type) reaches `t()` through a table from the value to its key. A value the table does not know is shown as is and is not passed to `t()`.
- An error that the page creates carries its key, as `AvatarError` in `lib/companion-avatar.ts` does; the page shows `t(err.key)`. Go errors are shown as they are.
- Accessible names, `alt` text, and placeholders go through `t()` too. Put a count or name in a placeholder (`t("Remove {name}", { name })`) instead of joining strings.
- Format dates and numbers with `localeTag()` from `i18n.ts`, not the browser locale, and do not branch on `getLocale()` for copy.
- `lib/i18n-coverage.test.ts` fails on an entry that the sources never use, on placeholders that differ between the English and Chinese strings, on a hand-written language branch, and on an English literal in `aria-label`, `alt`, `title`, `label`, `description`, or `placeholder`.

Show the name of a project or file with `pathName()` from `frontend/src/lib/paths.ts`, never by splitting on `/`. On Windows it splits on `\` and `/` and keeps a drive or UNC root whole (`C:\`, `\\server\share`); elsewhere only `/` separates. Go does not send project names; the page derives them from the path.

## Debug

### Browser UI

`bun run dev:web` is for layout, style, and state debugging. Mock data covers:

- Projects, sessions, and files.
- Chat streaming, code blocks, Mermaid, and math.
- Approval, trust, MCP, worktree, and sign-in dialogs.
- Settings changes, including font size and send key.

Mock data does not send real model requests.

### Real pi

`bun run dev` uses real pi. During a test:

- The pi version must be between `1.6` and `2`.
- Sessions write to the pi data directory.
- Tool calls execute for real.
- Test projects must not contain important data.

### Real pi tests

```sh
bun run test:real-pi
```

The script runs the real pi tests against the pinned floor and latest pi, each under a temporary `HOME` and pi profile; it never uses your pi. CI runs it in the `frontend` job. To run one test against your own pi instead:

```sh
BRANDY_AGENT_INTEGRATION=1 go test ./internal/agent -run TestStartAndInspectRealPi
```

See [Testing](testing.md#real-pi-tests).

### Logs and errors

- App startup errors go to stderr.
- When the pi process crashes, the interface shows the last stderr lines.
- Diagnostics contains paths and versions, not prompts or credentials.
- Do not print prompts, credentials, or full session content in code.

## Code rules

- Do not fake tool results, approval results, or session state.
- Do not swallow errors. Add context, and deliver the error to the user or an error handler.
- pi session, credential, model, and trust files are read-only. User actions are the exception: delete a session, write `mcp.json`.
- Resolve symlinks in new path checks.
- Set byte limits in new session file reads.
- Use virtualization or a size limit in new lists.
- Implement the UI for a new setting, or delete the setting.
- Delete bindings and generated files with the code.
- Documentation: user pages cover user behavior; developer pages cover design and evidence.

## Pull requests and merging

These rules apply to every PR into `main`, including Dependabot PRs.

Use the [PR template](../.github/pull_request_template.md) to record documentation changes, verification results, and anything you could not verify.

- Merge with **Squash and merge** only. The squashed commit title follows the commit rules in [`AGENTS.md`](../AGENTS.md); do not use merge commits or rebase merges.
- Merge only when every required check is green on the PR's latest commit. A cancelled or skipped run does not count; re-run it. The required checks come from `.github/workflows/ci.yml`, which runs on every pull request:
  - `go`
  - `frontend`
  - `windows-go`
  - `package-macos`
  - `package / windows`, `package / linux` (the jobs of `.github/workflows/package.yml` that `ci.yml` calls)
  - `install / windows (amd64)`, `install / windows (arm64)`, `install / deb (amd64)`, `install / deb (arm64)`, `install / rpm (amd64)`, `install / rpm (arm64)` (the jobs of `.github/workflows/install.yml`)
  - `cross-build (linux/amd64)`, `cross-build (linux/arm64)`, `cross-build (windows/amd64)`, `cross-build (windows/arm64)`, `cross-build (darwin/arm64)`, `cross-build (darwin/amd64)`
- `audit` (`.github/workflows/security.yml`) runs on a PR only when it changes `go.mod`, `go.sum`, `package.json`, `bun.lock`, `scripts/pi-contract/`, `scripts/audit.sh`, `scripts/audit-allow.txt`, or `security.yml` itself. When it runs, it must be green as well. It cannot be a required status check in GitHub: a required check that never runs leaves every other PR waiting.
- CI tests the PR merged with `main` as it was when the run started. When `main` has moved since the last green run, update the branch and wait for the new run before merging.
- The head branch is deleted after the merge.

### Repository settings (admin)

A CI workflow does not by itself stop a merge. The rules above are enforced only after a repository admin applies these settings; check them before relying on them:

1. Settings → General → Pull Requests: allow squash merging only (clear "Allow merge commits" and "Allow rebase merging").
2. Settings → General → Pull Requests: enable "Automatically delete head branches".
3. Settings → Rules → Rulesets (or Branches → Branch protection rule) for `main`:
   - require a pull request before merging;
   - require status checks to pass, with "Require branches to be up to date before merging", and add the eighteen checks listed above (`go`, `frontend`, `windows-go`, `package-macos`, `package / windows`, `package / linux`, the six `install / …` checks, and the six `cross-build (…)` checks). Do not add `audit`;
   - block force pushes and deletion of `main`;
   - apply the protection to administrators, as the current `main` rule does.

`scripts/release.sh` pushes the release commit and tag directly to `main` (see [release](release.md)). A direct push to a protected `main` requires an explicit bypass for the release maintainer. Verify that access before running the release script; admin access alone is not enough when protection applies to admins.

## Build the local app

```sh
bun run build
open "build/darwin-arm64/brandy.app"
```

A local build uses an ad-hoc signature. Gatekeeper can ask on the first open.

Cross-platform builds, signing, update keys, and release steps are in [Build, sign, and release](release.md).

## Related

- [Architecture and data flow](architecture.md)
- [Feature implementation](features.md)
- [Testing](testing.md)
- [Pitfalls](pitfalls.md)
- [Decisions](decisions.md)
