# Build and release

English | [简体中文](release.zh.md)

`VERSION` is the local version and initial release line. `brandy-agent` is the package slug and executable name; the application window uses `brandy`. The app identifier is `org.brandy-agent.desktop`. This is not an in-place update for a different installation and does not migrate its data.

## Build without publishing

```sh
bun install --frozen-lockfile
bun run check
BRANDY_AGENT_VERSION=$(cat VERSION) ./scripts/release.sh build
```

This writes build outputs under `build/`. Local builds cannot upload. Use `bun run build` for the default host build; it uses the same packaging checks. `build` runs two steps that can also run on their own: `release.sh web` builds the frontend, checks it for the crash probe, and writes the license notices; `release.sh package [mygo build flags]` has mygo assemble and sign packages from that output without running npm code, and fails if the `web` output is missing. Check the name, identifier, version, executable, and notices in the package. Test startup with a fresh home and a compatible pi. One source build does not verify every installer or architecture.

The packaging script writes `THIRD_PARTY_NOTICES.md` before signing. It combines the dependencies Vite includes in the app, CSS and asset notices, and Go packages selected across the supported desktop targets. A missing license or an unreviewed license expression or Go module blocks packaging. When dependencies change, review their actual terms and required notices; do not add exceptions just to make the build pass.

## Prepare signed updates

Updates are off when there is no project public key and update source. For a signed release, use a key pair dedicated to this project. `scripts/update-keygen.sh` takes an absolute path to a new directory outside the repository. Store its private key in the release secret store; never commit it or include it in logs. The workflow uses `BRANDY_AGENT_UPDATE_PUBLIC_KEY` as a repository variable and `MYGO_UPDATER_PRIVATE_KEY` as a secret. A local build can read the secret from `MYGO_UPDATER_PRIVATE_KEY_FILE`; `release.sh` prefers the file when both are set, so the release workflow refuses to sign when a key file is present.

Use `BRANDY_AGENT_UPDATE_GITHUB` for this project's GitHub release repository or `BRANDY_AGENT_UPDATE_URL` for an explicitly managed feed. The GitHub workflow always uses its own repository. Do not reuse a feed or key from another product. Verify a signed update with a disposable key and a test feed before configuring production. macOS signing and notarization are separate from update signing. Updates download full archives; delta updates are disabled.

## Release scheduling

The maintainer decides when to release ([#86](https://github.com/xcongcc/brandy-agent/issues/86)). No release candidate sequence is currently planned. A green `main` CI does not itself authorize publication. The release checks and manual QA below still apply.

## Release candidates

If the maintainer explicitly authorizes a candidate, use the following procedure. A release candidate such as `0.1.0-rc.2` is a draft for testing the final version's installers. It never gets its own changelog section and is never published. Versions are `X.Y.Z` or `X.Y.Z-<prerelease>`; the release script rejects build metadata (`+...`).

1. Add the final version's section (`## 0.1.0`) to both changelogs on `main`.
2. Push the tag (`git tag v0.1.0-rc.2 && git push origin v0.1.0-rc.2`). The Release workflow builds and verifies a draft for it; check it with `./scripts/release.sh verify 0.1.0-rc.2`.
3. For another candidate, fix `main` and push the next number. Do not move or reuse a candidate tag.
4. Publish the final version from `main` with an explicit version: `BRANDY_AGENT_VERSION=0.1.0 ./scripts/release.sh publish`. `publish` refuses a candidate version. Candidate tags do not count as releases: the suggested next version and the changelog range ignore them, but set the version explicitly anyway.

`scripts/release.sh package` (and so `build`) handles a candidate's update notes. mygo signs the changelog section of the exact version into each update manifest, so for a version with a `-` suffix the script writes the base version's section, under a heading for the candidate, to `.cache/release-notes/CHANGELOG.md` and passes it to `mygo.config.ts` through `BRANDY_AGENT_UPDATE_CHANGELOG`. The build stops if `CHANGELOG.md` has no base section. Final versions use `CHANGELOG.md` directly.

mygo names Linux packages with the package manager's version (`brandy-agent_0.1.0~rc.2_amd64.deb`, `brandy-agent-0.1.0~rc.2-1.x86_64.rpm`). The release stage copies them under the SemVer names that the download table links to. Windows file version resources keep only the numbers (`0.1.0.0`); the version strings keep the full candidate version.

## Publish with authorization

1. Verify the maintainer's SSH identity. Set `BRANDY_AGENT_RELEASE_ACTOR` to the expected GitHub CLI login and `BRANDY_AGENT_RELEASE_REPO` to `OWNER/brandy-agent`. The script checks the actual login and requires the Git `origin` fetch and push URLs to match the intended repository before proceeding.
2. Add the matching version to both changelogs. Inspect the actual artifact names and license notices before continuing.
3. Run `./scripts/release.sh publish <version>` only when authorized to push and publish. It runs the full checks, pushes `main` and the tag, waits for the matching workflow, validates the draft's assets for that tag, and publishes.
4. Run `./scripts/release.sh verify <version>` to check an existing draft without changing it. This verifies asset digests and checks that each update manifest points to its target's archive.

The workflow builds each platform without uploading to Releases (see [Release workflow](#release-workflow)). It compares the notices inside the packaged payload with the source and generated notices, and verifies update archives with the project public key. For the Windows and Linux installers it also checks that the payload carries exactly the files of the same target's update archive, byte for byte (for deb and rpm also the executable bits; 7z does not restore modes from an NSIS installer), and checks the Debian and rpm metadata (name, version, architecture, the GTK 3 and WebKitGTK 4.1 dependencies, and the rpm digests). The upload job checks the version, commit, update public key, and asset digests, then generates one `SHA256SUMS`, including the update manifests. It requires the remote tag to point to the verified commit and writes only to a verified draft. GitHub can answer 404 for a draft created moments ago, or list it a moment late, so right after creating the draft the job retries a 404 or a missing draft for up to about 15 seconds; any other error, or a 404 for a draft that already existed, fails at once. An existing asset with identical bytes is kept; different bytes require a new version or an authorized draft correction. Before the upload, the `install` job installs and uninstalls each Windows and Linux package on clean Windows runners and in `ubuntu:24.04` and `fedora:45` containers. None of this launches the app or applies an update, so it does not prove that the app or an update runs on a target machine. The macOS disk image is checked for its notices only and is not installed.

[scripts/release-notes-header.md](../scripts/release-notes-header.md) is the download table. Its links must match the artifacts that mygo produces. Do not publish without checking the installed package, the app's configured update source and key, and the included licenses on each supported target.

## Release workflow

`.github/workflows/release.yml` runs on a `v*` tag push or a manual run from a tag. Its jobs:

1. `guard` stops a run that did not start from a version tag. A manual run on a branch fails here, and every later job is skipped.
2. `quality` calls `ci.yml` for the tagged commit, with read-only permissions and no secrets. Every CI job, including `package-macos`, must pass before `build` starts. This covers the release commit, which reaches `main` without PR checks, and candidate tags.
3. `web` runs alongside `quality`. It installs the npm dependencies and runs `release.sh web`. It has no secrets and passes on only `frontend/dist` and `THIRD_PARTY_NOTICES.md`, as the `brandy-web` artifact.
4. `build` needs `quality` and `web` and calls `.github/workflows/package.yml` with `signing: release`, once per platform. It passes `MYGO_UPDATER_PRIVATE_KEY` to it by name; no other job gets the key. The package job runs no npm code: no package install, no `bun run`, and no restored Go or Bun cache. It copies only `frontend/dist` and the notices file from `brandy-web`, creates an empty `node_modules` so Bun cannot install a package on import, and runs `release.sh package`. Only that step receives `MYGO_UPDATER_PRIVATE_KEY`, and it fails when `MYGO_UPDATER_PRIVATE_KEY_FILE` is set. `release-bundles.ts stage` then checks the packages and records the public key it verified the updates with in `verified.json`.
5. `install` needs `build` and calls `.github/workflows/install.yml` on the `brandy-release-*` packages (see below). It has no secrets.
6. `upload` needs `build` and `install` and is the only job that can write to the repository. It refuses a `verified.json` whose public key is not `BRANDY_AGENT_UPDATE_PUBLIC_KEY`.

CI calls the same `package.yml` for Windows and Linux on every change (the `package / windows` and `package / linux` checks), with `signing: disposable` and no secrets. The package job then creates an update key pair that exists only in that job, and the same `release.sh package` and `release-bundles.ts stage` run as in a release. Its version is `<VERSION>-ci.<run number>`, a prerelease no release uses, so `CHANGELOG.md` must have the `VERSION` section (`release.sh publish` writes both together). The staged packages are uploaded as `ci-package-windows` and `ci-package-linux` for three days. CI then calls `install.yml` on them (the six `install / …` checks).

`.github/workflows/install.yml` installs each Windows and Linux package on a clean machine, checks it, and removes it: the NSIS installers on `windows-latest` (amd64) and `windows-11-arm` (arm64) with `scripts/install-check.ps1`, the deb packages in an `ubuntu:24.04` container and the rpm packages in a `fedora:45` container, each on `ubuntu-latest` (amd64) and `ubuntu-24.04-arm` (arm64), with `scripts/install-check.sh`. The containers start without the runner image's preinstalled libraries.

The Windows check installs silently into a folder with a space, compares the installed files with the update archive byte for byte (plus `Uninstall.exe`), checks the executable's version resource, the Settings > Apps entry, the Start menu shortcut and the absence of a desktop shortcut, then launches `Uninstall.exe /S` the way Settings > Apps launches the uninstaller. It checks the launcher exit code and gives the temporary `Un.exe` two minutes to exit. CIM accepts query timeouts in whole seconds, so the last query can return after the budget expires. A late result fails the check even if it reports no child. The Windows job's 15-minute timeout is separate. It tracks only children whose parent ID equals the launcher's PID and whose creation time falls within the launcher's lifetime, using PID and creation time together to reject reused PIDs without opening child process handles. A matching name and parent with an unreadable creation time fails the check. It then verifies that the entry, shortcut, and entire install folder are gone. Both Windows jobs run `scripts/install-check-uninstall.test.ps1` first with synthetic process and cleanup fixtures.

The Linux check installs with `apt-get` (no recommended packages) or `dnf` (no weak dependencies), so the declared dependencies must be enough; compares `/opt/brandy-agent` with the update archive, byte for byte and with executable bits; checks the desktop entry with `desktop-file-validate`, the icons, and that `ldd` finds every library; runs `rpm -V` for rpm; then purges or removes the package and checks that its files are gone. Nothing launches the app: this proves the packages install and uninstall, not that the app runs.

The containers are `ubuntu:24.04` and `fedora:45`, each pinned to the digest of its multi-architecture index. Before each release, the release maintainer checks that both are still supported releases; when a newer Ubuntu LTS or Fedora release is out, or one reaches end of life, they update the tag and digest in `install.yml` in a normal PR (`docker buildx imagetools inspect <image>:<tag>` prints the index digest). Releases depend on GitHub's `windows-11-arm` and `ubuntu-24.04-arm` runners: when one is unavailable, the release waits at `install`.

A package signed with the disposable key cannot reach a release: the release build refuses a key file, and `upload` refuses any public key but the repository variable.

`scripts/workflows.test.ts` (in `bun run check` and CI) fails when an action is not pinned to a commit, when `build` no longer needs `quality` and `web`, when the key appears anywhere but `build`'s `secrets` and the `release.sh package` step of `package.yml`, when `package.yml` gains npm code or a restored cache, when the disposable key step can run outside `signing: disposable`, when a caller other than the release `build` signs with `release` or passes secrets, when `upload` lacks the public key or no longer needs `install`, when `install` no longer installs the `brandy-release` packages after `build`, when CI no longer installs its packages, or when `install.yml` uses a secret. It also runs the signing step's script with each mode and key combination. Do not add an install or dependency step to `package.yml`.

These still run while the key is present: mygo, the Go toolchain, this repository's Go code and its Go module dependencies (mygo runs the app to generate the TypeScript client), Bun evaluating `mygo.config.ts`, and the platform's signing and packaging tools. `mygo.config.ts` therefore imports only types from `mygo-cli`; a runtime npm import stops the release build with `Cannot find package`. Go dependencies are pinned by `go.sum` and scanned by `bun run audit`. mygo passes its whole environment, the key included, to these child processes; [#95](https://github.com/xcongcc/brandy-agent/issues/95) tracks removing it upstream.

Do not start CI by hand on a release tag (`gh workflow run ci.yml --ref v…`). That run shares the concurrency group of the release's `quality` call and cancels it; `build` and `upload` are then skipped and no draft changes. Once the stray run is gone, re-run the release with `gh run rerun <id>` or `./scripts/release.sh publish`, which re-runs a cancelled run.

A release run takes longer than CI alone: it runs all of CI first (including the CI packages and their install checks), `build` compiles without a Go cache, and `install` installs the release packages before `upload`.
