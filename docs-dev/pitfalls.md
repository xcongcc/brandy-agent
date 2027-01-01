# Pitfalls, mistakes, and corrections

[English](pitfalls.md) | [简体中文](pitfalls.zh.md)

This file exists so we do not rediscover the same traps. Each entry says what
happened (or was proven by inspection), the consequence, and the rule that
prevents it.

## RPC and pi

### P-001 — RPC project trust has no UI
**Evidence.** `createProjectTrustContext` in pi's CLI passes
`hasUI: isInitialRuntime && trustPromptMode === "interactive"`. A bridge
extension's `project_trust` handler saw `hasUI: false`; no dialog appeared and
project extensions stayed unloaded.
**Rule.** Detect trust in the app, ask there, pass `--approve` only after
consent. Do not rely on a `project_trust` extension hook in RPC.

### P-002 — `--approve` is required for project-local resources
**Evidence.** `get_commands` omitted a local `.pi/extensions/demo.ts` extension
without `--approve`, and included it with `--approve`.
**Rule.** Trust is a session-start flag. Changing trust requires restarting the
session process.

### P-003 — `ctx.ui.custom()` is unavailable in RPC
**Evidence.** pi's RPC extension UI docs: `custom()` returns `undefined`;
terminal input, custom editors, themes, and component factories are no-ops.
Some extensions fall back to text/select; `ask_user_question` has an RPC
fallback; `pi-subagents` has an opt-in host component protocol we do not
implement.
**Rule.** Implement every RPC UI primitive we can; detect TUI-only behavior and
explain it. Never pretend custom components render.

### P-004 — Extension status/widget traffic is noisy
**Evidence.** Startup with the installed 16 packages emitted ~20 UI requests
before the first prompt (powerline widgets, LSP status, subagent status, goal,
loop). Some strings contain ANSI escapes and TUI box drawing.
**Rule.** Strip ANSI, dedupe by key, cap visible chips, put full statuses in a
drawer, and make raw TUI widgets opt-in (default off). Never render every
`setWidget` inline.

### P-005 — JSONL framing is not `readline`
**Evidence.** pi docs: split only on LF; U+2028/U+2029 are valid inside JSON
strings and Node's `readline` splits on them.
**Rule.** Read bytes until `\n`, strip optional `\r`, parse. When writing
commands, escape U+2028/U+2029 if the writer is line-based (we write JSON lines;
Go's encoder escapes them by default, but test).

### P-006 — stdout backpressure stalls pi
**Evidence.** pi docs: a client that stops reading can stall the process.
**Rule.** Dedicated reader goroutine, bounded queues, coalescing for deltas, no
blocking the mygo main thread.

### P-007 — Shutdown is not `kill`
**Evidence.** pi docs: closing stdin starts an orderly shutdown; SIGTERM/SIGHUP
also; a second signal exits at once. Extensions may need time.
**Rule.** Close stdin, wait ~3 s, then kill. Surface an exit event with stderr
tail. Never silently kill a running turn without user intent.

### P-008 — One session, one writer
**Evidence.** pi does not prevent two processes opening the same session file.
pi-gpui uses lease files; terminal pi does not.
**Rule.** Open a session at most once in the app. Never silently run two
writers.
**Status.** No lease is written. Within one app instance the agent manager
reserves the absolute session path and waits for the previous writer to exit
before it starts another; a page reload stops every session first
(ADR-039). mygo's single instance lock keeps a second launch of the same app
from running its own manager. Not covered: the `bun run dev` build beside the
packaged app (each has its own lock but both use `~/.brandy-agent/`), two
paths to one file (a symbolic link), and another pi using the brandy
profile.

### P-009 — Resuming blocks on `get_messages`
**Evidence.** 243 messages / 566 KB / ~1.5 s including startup.
**Rule.** Paint from JSONL first, start pi in parallel, reconcile later. Do not
block the window or composer on pi startup; queue prompts until ready.

### P-010 — Subagent sessions pollute the session list
**Evidence.** `~/.pi/agent/sessions/--cwd--/<session>/<run>/<id>/run-0/session.jsonl`
contains child sessions. A naive recursive scan lists them as chats.
**Rule.** Only direct children of the workspace session directory are main
sessions; mark nested files as subagent runs and hide them from the main list.

### P-011 — `get_messages` includes roles the UI must map
**Evidence.** Returned roles: `system`, `user`, `assistant`, `toolResult`,
`custom`; system messages contain prompt sections/tools.
**Rule.** Never render system messages as chat. Pair tool calls/results by
`toolCallId`; handle custom/display messages explicitly.

### P-012 — Model may be unavailable on resume
**Evidence.** ThinkRail spec: a saved session model can be absent from the
current provider catalog; silent fallback bills a different model.
**Rule.** Show the saved/selected model; if pi reports it unavailable, block
sending and ask the user to pick a model. Never silently run a different one.

### P-013 — Auth needs a TTY
**Evidence.** `pi auth login` errors without an interactive terminal; pty
prototype works.
**Rule.** Use a pty for login, stream output through typed IPC, never log it,
and never persist credentials ourselves.

### P-014 — Login output may contain secrets
**Rule.** The pty buffer lives in memory only; clear on close; do not write it
to logs, diagnostics, or crash reports. Warn that the terminal is a credential
surface.

### P-015 — Extension API drift
**Evidence.** pi 1.x adds/changes extension fields; the bridge must work on the
supported range. On pi 1.6.0 and 1.6.1 a bridge whose `session_start` throws
only produces `extension_error`, pi still answers `get_state`, and the
session used to report ready with approvals half set up; `pi.on` with an
unknown event name is accepted silently, so a renamed `tool_call` would stop
approvals without any signal.
**Rule.** The bridge checks the APIs it calls and Go requires its handshake
before a session is ready; a missing API or a failed start refuses the
session (ADR-030). Only the title and the Auto check (`streamSimple`) and
tree navigation (`navigateTree`) degrade. Event names cannot be checked at
runtime: CI proves that all nine `pi.on` events fire on the pinned floor and
latest pi (`bridgeEvents`, `scripts/test-real-pi.sh`). For a pi release CI
has not tested, the gap remains until its Dependabot PR runs the tests.

## Frontend and performance

### P-016 — O(n²) streaming
**Evidence.** PI-Desktop ADR 0242: sending cumulative snapshots per token was
the root cause of long-turn slowdowns.
**Rule.** Delta-only wire format; 16 ms coalescer; flush before boundaries;
replace the message at `message_end`.

### P-017 — Re-rendering the whole transcript per token
**Evidence.** PI-Desktop ADR 0130: mounted rows retained React trees, Markdown
ASTs, and Shiki tokens; per-frame memo walked every row.
**Rule.** Virtualize/window the transcript, memoize rows by stable IDs, keep the
live tail in its own component, and avoid parsing Markdown for unchanged blocks.

### P-018 — Markdown/HTML injection
**Rule.** Streamdown hardens/sanitizes agent-provided HTML before rendering it.
Do not add custom rehype plugins that bypass that pipeline. Never navigate the
webview to model-provided links; only open `http(s)`/`mailto` links through the
OS on an explicit click, and never treat `data:` URLs as trusted.

### P-019 — Huge tool results
**Evidence.** Tool results can contain base64 images and thousands of lines.
**Rule.** Cap bytes per event to the renderer; stream/expand on demand; keep full
output in pi's file or fetch by path. Show truncation honestly.

### P-020 — Scroll fights the user
**Rule.** Follow the tail only when the user is at the bottom; preserve the
anchor when prepending history; never force-scroll while reading.

### P-021 — IME and send shortcuts
**Rule.** Leave IME confirmation Enter to the input method, before handling app
suggestions or submission. Some WebViews report `keyCode === 229` even when
`isComposing` has cleared. Every Enter handler on a text field checks
`isImeEnter` from `lib/ime.ts`. Test confirmation and the next ordinary Enter with
Chinese and Japanese input in the desktop app.

## Desktop shell

### P-022 — Finder PATH
**Evidence.** pi-gpui's principles and docs: apps launched from Finder do not
inherit nvm/fnm/Bun PATH.
**Rule.** Resolve pi via explicit setting, inherited PATH, common locations, then
the user's login shell (`$SHELL -lic 'printf ...'`) with a timeout. Cache it.

### P-023 — Window flashes white
**Rule.** Set `BackgroundColor` to the page background and show on
`OnReadyToShow` for a polished first paint.

### P-024 — Traffic lights overlap custom chrome
**Rule.** Use `TitleBarHiddenInset`, respect `--mygo-titlebar-*` CSS variables,
mark drag regions, and keep interactive controls `no-drag`. Test macOS light/
dark and full screen.

### P-025 — Quit while runs are active
**Rule.** Warn with the number of running sessions; give Cancel/Quit choices;
close stdin for orderly pi shutdown; never leave orphaned children silently.

### P-026 — Trusted page + untrusted content
**Rule.** The app's page is trusted and may call Go. Do not render third-party
HTML in it. Use sanitized Markdown or an untrusted webview/custom scheme for
user HTML previews.

### P-027 — Logs leak prompts/secrets
**Rule.** Log operational metadata only. Never log message content, pty output,
tokens, `.env` values, or auth headers. Diagnostics copy is redacted.

## Process and documentation

### P-028 — Silent semantic merges
**Evidence.** pi-agent-desktop's ownership doc: structural drift can merge
cleanly and be wrong.
**Rule.** We do not fork an upstream app. For the bridge and pi types, keep a
small compatibility layer and tests instead of copying large code.

### P-029 — Scope creep into an IDE
**Evidence.** ThinkRail/PI-Desktop feature lists; hundreds of ADRs.
**Rule.** V1 is a desktop coding agent, not an IDE. Deferred list is explicit.
Every panel must earn its place with a daily workflow.

### P-030 — Assuming instead of measuring
**Rule.** Performance, memory, startup, and trust behavior are measured and
recorded in `testing.md`. Inferences are labeled as such in docs and chat.

### P-031 — Do not duplicate installed extension tools (Q6)
**Context.** The user's install includes `todo`, `ask_user_question`, `subagents`,
skills, and guard/status extensions. Registering our own versions would shadow
or double-prompt.
**Rule.** Our bridge only registers `brandy-agent-*` commands and session status. It
never registers `todo`, `ask_user_question`, `plan`, or `subagents`. The UI
renders installed tool results and asks the installed ask extension through its
RPC fallback.

### P-032 — Do not double-prompt guard packages
**Context.** `cc-safety-net` and similar packages may already intercept tool
calls. Two guards produce two approvals and confuse the user.
**Rule.** Detect known guard packages/commands from `get_commands` and package
list; default our guard off when one is present; state which guard is active.

### P-033 — mygo dev and a separate Vite server fight for the port
**Context.** Running `bun run dev:web` for browser QA and then `mygo dev` makes
mygo's dev server fail with `Port 5173 is already in use`, though the app still
loads the existing server.
**Rule.** Stop the standalone Vite server before `mygo dev`, or set a different
`devUrl`/port for the run. Record which server the app is actually loading.

### P-034 — Fire-and-forget extension UI is not a blocker
**Symptom.** The first real session showed "An extension is waiting for input"
because every `extension_ui_request` was treated as a dialog.
**Cause.** Startup packages emit `setStatus`, `setWidget`, `notify`, `setTitle`,
and `set_editor_text`; only `select`/`confirm`/`input`/`editor` block.
**Rule.** Split fire-and-forget from dialogs; never surface a fire-and-forget
request as an error. Store statuses/widgets and queue only real dialogs.

### P-035 — Usage objects vary; guard every read
**Symptom.** A synthetic session fixture without `usage.cost` triggered a
`totalTokens` error in a user extension and a frontend render risk.
**Rule.** Normalize usage at the boundary (`normalizeUsage`) and guard every
display/stats read. A usage-less assistant message can exist in old or crafted
sessions even if pi normally writes usage.

### P-036 — HMR reload loses the active session (dev only)
**Symptom.** Editing frontend code reloads the webview; the active session
returns to the home state because the store is in memory.
**Rule.** Do not treat this as production behavior. For QA, relaunch with the
dev deep link (`BRANDY_AGENT_OPEN_SESSION` / `?session=`). A full reload, in
development or production, stops every session (ADR-039), lists the open
saved chats again, and starts only the last selected one; hot module replacement loads no new page and stops
nothing.

### P-037 — `--session` resume with crafted history can break extensions
**Evidence.** A hand-written seed assistant message without `usage` made an
installed extension throw on the first prompt; the same prompt in pi's CLI with
`--no-session` worked.
**Rule.** QA fixtures must look like pi's own output (include usage and model
fields). Never conclude the app is broken from a malformed fixture.

### P-038 — Plan mode must keep read-only shell access
**Symptom.** The first plan-mode draft removed `bash` entirely, so the model
could not inspect the project beyond file tools.
**Rule.** Keep `bash`/`powershell` active in plan mode and block mutating
commands in `tool_call`; do not equate "read-only" with "no shell".

### P-039 — Fast transcript migration race
**Symptom.** A resumed session painted the fast transcript, then the session
key changed from the temp path key to pi's app id and the entries disappeared.
**Rule.** `openSummary` awaits both the transcript read and pi start before
migrating, and uses whichever entries are present; it also buffers events for
an unknown app id.

### P-040 — Status and dialog UI are different protocols
**Symptom.** Startup packages looked like blocking dialogs because every
`extension_ui_request` was surfaced as an error.
**Rule.** Fire-and-forget (`notify`, `setStatus`, `setWidget`, `setTitle`,
`set_editor_text`) updates state; only `select`/`confirm`/`input`/`editor`
queue a blocking dialog.

### P-041 — Usage objects are not guaranteed
**Symptom.** A synthetic session without `usage` made an installed extension
throw on `totalTokens`; a frontend guard prevents the app from adding its own
failure.
**Rule.** Normalize usage at ingestion; render with optional cost/tokens.

### P-042 — Bridge source must be versioned
**Symptom.** Editing `bridge.ts` without bumping `bridge.Version` leaves pi
loading the old file from app data.
**Rule.** Bump `internal/bridge/bridge.go` `Version` whenever the source
changes; `Ensure` writes a new file and removes older `brandy-agent-bridge-*.ts`.

### P-043 — Approval text needs human risk labels
**Symptom.** The first approval dialog showed a raw regular expression, which
does not help a user decide.
**Rule.** Map detection rules to labels ("recursive delete", "package install",
"outside the workspace") and include the command/path.

### P-044 — Trust decisions are app-owned but pi-compatible
**Symptom.** RPC has no trust UI; without a flag project resources silently do
not load.
**Rule.** Read pi's `trust.json`, keep PiS's decision in app settings, and
pass `--approve` only after consent. Never write pi's trust file.

### P-045 — Q6 extension conflicts
**Symptom.** Detected `cc-safety-net` would double-prompt with the built-in
approval guard; a generic `todo`/`ask` registration would shadow user tools.
**Rule.** Detect known guards and default our guard off unless forced; bridge
commands are `brandy-agent-*`; never register `todo`, `ask_user_question`, `plan`, or
`subagents`; surface an installed plan command instead of claiming it.

## UI system, Markdown, and packaging

### P-046 — Unlayered button resets beat Tailwind utilities
**Symptom.** The disabled Send button showed a dark arrow on a gray circle, and
`text-subtle` on menu and toolbar buttons did not apply.
**Cause.** `button, input, textarea { color: inherit }` was unlayered. Tailwind
utilities live in `@layer utilities`; unlayered CSS wins regardless of
specificity.
**Rule.** Put element resets in `@layer base`. Never place global element
selectors outside a cascade layer when Tailwind utilities must override them.

### P-047 — Source maps inflated the embedded app
**Symptom.** The release `.app` grew from 14.4 MB to 43.8 MB after the Markdown
renderer landed; `frontend/dist/assets` contained 687 files, 21 MB of them
`.map` files.
**Rule.** Emit production source maps only when a separate debug artifact is
needed. Vite production builds ship `sourcemap: false`; this restores the app to
22.7 MB.

### P-048 — Do not advertise shortcuts that are not wired
**Symptom.** The palette showed `⌘⇧T`, `⌘⇧C`, and `⌘⇧M`, but only the palette
displayed them; the keys did nothing. The composer said "Esc stops", but no
global Escape handler existed.
**Rule.** Every displayed shortcut must be implemented and tested in the
window-level key handler. Escape must be gated: skip when a Base UI dialog
(`[data-slot="dialog-popup"]`), menu, or pending extension dialog is open; check
`defaultPrevented` so a composer suggestion menu can consume it.

### P-049 — External links navigate the webview
**Symptom.** Clicking a Markdown link would replace the app page with the target
site.
**Rule.** Intercept `http:`, `https:`, and `mailto:` anchors at the document
level, prevent default, and call the shell's `OpenExternal`. Skip events already
handled by a component (for example the provider docs link).

### P-050 — Streamdown math needs explicit single-dollar opt-in
**Symptom.** `$O(1)$` rendered literally even though the math plugin and KaTeX
CSS were present.
**Cause.** `@streamdown/math` defaults `singleDollarTextMath` to false.
**Rule.** Build the plugin with `createMathPlugin({ singleDollarTextMath: true,
errorColor: "var(--danger)" })`. Keep KaTeX CSS imported only once. Tables,
fenced code, and `$$` blocks work with the default plugin.

### P-051 — A blank live session hid the starter cards
**Symptom.** Clicking New chat after a session existed showed a large empty
transcript with only "New chat", while the initial home showed the three
starter actions.
**Rule.** Render `EmptyState` for any active session with no parsed items and no
error/loading run, not only when there is no active session.

### P-052 — Settings showed the placeholder instead of the detected pi
**Symptom.** The pi executable field was empty when `settings.piPath` was unset,
even though bootstrap had `pi.path`; users saw a placeholder path and could not
tell what was in use.
**Rule.** Initialize the editable field from `settings.piPath ?? pi.path`, and
keep "Auto-detect pi" as the placeholder only when neither is present. Discovery
can finish after the dialog mounts, so re-sync the field each time the dialog
opens, and let a later configured or detected path replace it only while the
field still holds the last synced value; an unsaved edit is never overwritten.

### P-053 — shadcn `muted` is a surface, not text
**Symptom.** User bubbles and inline code turned dark gray because the app's
text token `--muted` was also shadcn's `--muted` background token.
**Rule.** App secondary text is `--subtle` / `text-subtle`; shadcn's `--muted`
maps to `--surface-2`, and `--muted-foreground` maps to `--subtle`. Do not
reuse a Tailwind color key for two meanings.

### P-054 — Virtualizing replaces scroll ownership, not just the list component
**Symptom.** Replacing Virtuoso with `useVirtualizer` initially mounted all 300
rows because the test harness let the scroll container grow to its content
height. After constraining it, scroll-to-latest and streaming growth needed to
be reimplemented; Virtuoso's `followOutput` and `atBottomStateChange` do not
exist in TanStack Virtual.
**Rule.** A virtualized transcript needs one owner for: constrained scroll
element, bottom threshold, pinned-end state, append behavior, late row growth,
and jump-to-latest. Test all five with a throwaway browser harness before
committing. Keep the scroll element bounded with a flex parent and `min-h-0`;
a webview test that shows all rows is a layout failure, not a virtualization
success.

### P-055 — A direct major update can split a transitive dependency
**Symptom.** `katex` updated from 0.16 to 0.19 as a direct CSS dependency, while
`@streamdown/math` continued to resolve its own KaTeX 0.16. The 0.16 markup uses
`.base`, `.strut`, and `.sizing`, which the 0.19 CSS renamed to `katex-*`, so
superscripts, subscripts, and limits rendered at full size. The fix is a
`package.json` override that keeps every KaTeX at the direct version.
**Rule.** When updating a direct dependency that also exists transitively,
check `bun pm ls <pkg>`, exercise the consuming UI (math, highlighting, icons),
and remove the split with an override when the consumers accept the newer
version. Do not silently assume the highest version is the one the
renderer uses. Prefer a direct version that matches the consumer when the
duplicate has no benefit.

### P-056 — macOS symlinked workspace paths create duplicate projects
**Symptom.** Opening `/tmp/brandy-agent-p0` added one project, then opening its
real pi session (which records `/private/tmp/brandy-agent-p0`) added a second project
with the same name.
**Rule.** Canonicalize workspace paths before comparison and persistence:
`filepath.Abs`, then `filepath.EvalSymlinks`, then `os.Stat`. Deduplicate
existing recents by canonical path on bootstrap and when adding/removing a
project. The page shows the last segment of the canonical path (`pathName`).

### P-057 — `git worktree list` returns canonical paths
**Symptom.** A worktree created under `/var/...` appeared in
`git worktree list` as `/private/var/...`, so the integration test compared
different strings and failed to find it.
**Rule.** Canonicalize worktree paths from porcelain output with
`filepath.EvalSymlinks` before returning them. Keep the user-entered path for
creation; compare and remove by the canonical form.

### P-058 — A project MCP override may carry only `enabled`
**Symptom.** A valid project `mcp.json` entry such as
`{"docs": {"enabled": false}}` has no command or URL. Treating it as a new
server would lose the user-level transport fields.
**Rule.** Merge project entries over user entries by name, and preserve the
user entry's command/args/URL/type when the project entry omits them. Only
replace transport fields the project explicitly sets; `enabled`, `exposure`,
and `description` may change independently.

### P-059 — Translation must run at render, not in a memo without locale
**Symptom.** Calling `t()` while building a `useMemo` value (for example a
palette group) stored English copy; switching language re-rendered the root but
the memo did not recompute, so part of the UI stayed English. Calling `t()` at
module scope has the same problem for starter labels.
**Rule.** Keep source strings as stable data and call `t()` during render, or
include the locale in the memo dependency. The root subscribes to locale changes
so plain render-time lookups refresh. Keep duplicate dictionary keys out: TS1117
catches them, but remove stale ranges rather than renaming one copy.

### P-060 — GitHub Actions major updates need consumer checks
**Symptom.** The action versions were several majors behind. `upload-artifact`
v7 and `download-artifact` v8 are ESM-based, and v8 makes a digest mismatch a
hard error instead of a warning. `action-gh-release` v3 runs on Node 24.
**Rule.** Pin every action to a commit SHA with its version in a comment
(`checkout@<sha> # v7.0.1`); `scripts/workflows.test.ts` enforces it. Keep the
`upload-artifact` v7 and `download-artifact` v8 lines on artifacts produced in
the same run so hashes match,
and keep `action-gh-release@v3`'s `draft: true` on re-runs. Build Windows on
Ubuntu with NSIS and macOS on a macOS runner; a Linux runner cannot ad-hoc sign
or create a DMG.

### P-061 — PTY exit can race the final output read
**Symptom.** The pty login test passed locally but failed on Ubuntu CI with
`missing echo: "Login prompt\r\nhello\r\n"`; the process had exited 0 but the
reader had not delivered the final `got:hello`.
**Rule.** Keep a `readDone` channel. After `cmd.Wait`, wait for the reader to
drain (bounded, in case a child holds the pty) before closing `ptmx` and
emitting the exit event. A login window must not disappear before its last
line is visible.

### P-062 — A product rename changes the app data directory
**Symptom.** The PiS build opened with default preferences and no trust
decisions because mygo derives the user data path from the display name; the
old `Pi Mygo` directory was still on disk until it was removed manually.
**Rule.** Treat data migration as a separate, explicit decision. The rebrand
leaves the old directory untouched instead of deleting or half-merging it;
remove it only after the user confirms no settings need copying. A future
migration can copy only settings, trust, and window state. Do not point two app
identities at the same directory.

### P-063 — A regex table cannot carry labels
**Symptom.** Smart approvals called `rule.re.test(...)` and `rule.label` on an
array of `RegExp` values. The array is executable JavaScript, so this only
failed when a risky bash command reached the guard.
**Rule.** Keep the regular expression and its risk id in one object, and
derive mutating-command regexes with `.map((rule) => rule.re)`. Type-check the
bridge with Vite+; the Go test that only greps bridge text cannot catch this.

### P-064 — Vite+ type-aware checks include the embedded bridge
**Symptom.** `vp check` followed `internal/bridge/bridge.ts` and reported a
missing `@earendil-works/pi-coding-agent` module even though the bridge runs
inside pi, not the frontend.
**Rule.** Declare the small external extension surface in
`internal/bridge/pi-coding-agent.d.ts` and guard dynamic tool input before
stringifying it. Do not silence the whole bridge with an ignore pattern; the
type checker found the real approval-table bug there.

### P-065 — Netlify detects bun.lockb, not bun.lock
**Symptom.** Netlify ran `npm install` before the docs build command because
the repository uses the text `bun.lock`, while Netlify documents automatic Bun
detection for `bun.lockb`.
**Rule.** For the manual deployment, build locally and upload
`docs-user-build/`. For Git integration, set the explicit
`bun install --frozen-lockfile && bun run docs:build` command and check the
deploy log. Do not add a second lockfile.

The build does not require a production origin. Configure it only in an approved deployment.

### P-066 — Vite+ replaces the separate tsc commands
**Symptom.** `tsc -p frontend/tsconfig.json` and `tsc -p tsconfig.json` repeated
the type checks that `vp check` already performs. `build:web` also ran tsc.
**Rule.** Keep one type-check gate: `bun run check:web`. The full gate is
`bun run check`. Use a temporary type error to confirm that Vite+ follows the
frontend and root configs. Do not add a second tsc path.


### P-067 — A draft release does not serve updates
**Symptom.** Release workflow run `45369540750` passed. It created `v0.0.3` as a
draft. GitHub still reported `0.0.2` as the latest public release. The update
feed still returned `0.0.2`.
**Rule.** A green Release workflow does not publish a release. After the asset
check, run `gh release edit vX.Y.Z --draft=false --latest`, then check
`isDraft=false` and `isLatest=true`. A draft is not an update source.

### P-068 — pi custom messages have no role wrapper
**Symptom.** Background-task notifications and other `custom_message` entries
with `"display": true` never appeared in the transcript. The Go reader put the
entry's `content` into `Entry.message`, but the frontend expected a message
object with `role` and `content`, so it skipped every note.
**Rule.** pi writes `custom_message` as `{customType, content, display}` at the
top level. Treat a non-message `Entry.message` as the content of a custom
message, and keep accepting the older `{role:"custom", content}` shape.

### P-069 — Project trust also covers ancestor `.agents/skills`
**Symptom.** Opening `repo/packages/app` showed no trust dialog even though
`repo/.agents/skills` existed. PiS saw no resources and started pi with
`--approve`, so pi loaded the ancestor skills with no PiS decision.
**Rule.** Mirror pi's `hasTrustRequiringProjectResources`: check `.pi` resources
in the workspace and `.agents/skills` in the workspace and every ancestor,
excluding the user's `~/.agents/skills`. Test the ancestor case with a temp
home.

### P-070 — A rename's new path is second in `--numstat -z`
**Symptom.** Renamed and edited files showed `+0 −0` in the changes panel. With
`-z`, a rename record is `add\tdel\t\0old\0new\0`; the reader keyed stats by the
old path while status reported the new path.
**Rule.** Take the second path (`records[i+2]`), skip both path records, and
cover a rename with an edit in the git integration test.

### P-071 — A probe's output pipe can outlive the probe
**Evidence.** The login shell and `pi --version` probes used `CommandContext`
with `Output`. A profile or wrapper that starts a background helper leaves it
holding stdout; `Wait` then blocks until the helper exits, past the context
deadline, and the shell probe sits behind a `sync.Once` that session start and
sign-in wait on.
**Rule.** Set `cmd.WaitDelay` on every probe that captures output, and treat
`exec.ErrWaitDelay` as success when the child exited cleanly. Test with a
fixture that runs `sleep 30 &` before printing.

### P-072 — Login events can arrive before Start returns the id
**Symptom.** A fast failure (pi prints an error and exits) left the login
dialog with a blank terminal. `Auth.Start` starts the reader and waiter before
it returns the id, and the dialog dropped every event until it had the id.
**Rule.** Subscribe once while the dialog is open, buffer all events while
`startAuth` is in flight, then replay only the returned id's events and handle
its exit once. Clear the buffers on cancel and close (P-014).

### P-073 — The pinned pty package has no Windows implementation
**Symptom.** `creack/pty` v1.1.24 returns `ErrUnsupported` from `Start` on
Windows, so both in-app sign-in modes failed with "operation not supported".
**Rule.** Windows uses ConPTY through `charmbracelet/x/conpty` (ADR-022); Unix
keeps `creack/pty`. `auth.Supported()` is the one source: on Windows it is true
only when kernel32 exports `CreatePseudoConsole` (Windows 10 1809 and later).
Otherwise `Auth.Start` fails early with `auth.ErrUnsupported`,
`Bootstrap.loginSupported` hides the sign-in entry points, and the user guide
gives the terminal method with `PI_CODING_AGENT_DIR` set to the brandy profile.
Check `Supported()` before `conpty.New`: its lazy procedure lookup panics when
the export is missing.

### P-074 — ConPTY output ends only after the pseudoconsole closes
**Evidence.** conhost keeps the output pipe open after the login process exits,
so a reader waiting for end of output before closing (the Unix order) waits its
whole limit and can lose the final output. `conpty.Close` closes the read
handle it returns, and before Windows 11 24H2 `ClosePseudoConsole` blocks until
conhost exits, which needs someone to drain the output. `cmd.Wait` does not
apply because os/exec did not start the process. `pi.cmd` runs `cmd.exe`,
which runs node: ending only the root process leaves node running, and Ctrl+C
makes `cmd.exe` ask "Terminate batch job (Y/N)?".
**Rule.** Read only from a non-inheritable duplicate of the output read handle,
made before the process starts; the reader owns it and closes it after
`ReadFile` reports the end or an error. After the login process exits, close
the pseudoconsole while the reader drains, and report the exit after the
reader ends or the drain limit passes; drop output that arrives later. Wait on
the process handle `CreateProcess` returns. Cancel and shutdown close the
pseudoconsole instead of sending Ctrl+C: conhost sends `CTRL_CLOSE_EVENT` to
the processes on its console process list, which is the graceful step. Real
pi (node) exits on the close event. A root process that ignores it,
including `cmd.exe` while its child ignores it, is not ended by conhost: if
the root is still alive 10 s later, brandy `TerminateProcess`es it with exit
code 32767 (`killedExitCode`). The drain limit is 10 s too. After the drain,
brandy ends every console process still in the login's job; that is the
guarantee, and GUI processes such as a browser stay open (P-090). Shutdown
can take up to about 20 s, plus at most 5 s (`endTreeLimit`) when a
terminated process does not exit. `Close` is a `sync.Once`, so a second
caller waits for the first; never call it under the manager or session lock.
Write and Resize fail once Close has started. Reserve the login slot before
starting the process so a refused second start has nothing to clean up.

### P-075 — `outline-none` defeats `focus-visible:outline-2` in Tailwind v4
**Evidence.** Most buttons, checkboxes, selects, text fields, and every tooltip
and popover trigger showed no ring on keyboard focus. Tailwind 4 compiles
`outline-none` to `--tw-outline-style: none; outline-style: none`, and
`focus-visible:outline-2` to `outline-style: var(--tw-outline-style);
outline-width: 2px`, so the width utility reads the style back as `none`. The
global `:focus-visible` rule sits in the base layer, which any utility beats.
**Rule.** Focusable controls do not add `outline-none` or `outline-hidden`; the
global rule draws the ring. Use them only where focus shows another way (popup
items with `data-highlighted`, inputs whose border or container shows focus).
`frontend/src/components/ui/focus-ring.test.ts` checks the shared controls and
rejects any class string that combines outline removal, including removal
behind a variant such as `[button,a]:outline-none`, with a
`focus-visible:outline-*` or `focus-visible:ring-*` utility, and any translucent
`focus:`/`focus-within:`/`focus-visible:` ring (`ring-*/NN`). A 50% ring is not a
substitute: it fell below 3:1 in seven of eight palette and mode combinations.

### P-076 — Viewport breakpoints and WebKit container queries ignore the interface zoom
**Evidence.** At a 1000 px window and UI 22, the top bar's right group ended at
1102 px: the header was 356 CSS px wide, but the `sm:` and `lg:` collapse rules
still matched. The interface size is `zoom` on `body`, and media queries ignore
it in both engines. Chrome evaluates container queries and resolves `rem` in
zoomed CSS px. The Playwright WebKit used in #111 evaluates container queries against the unzoomed width
(a 318 CSS px container at zoom 1.57 matched `max-width: 550px` and not
`max-width: 400px`) and, like WebKit 26.0 below, did not zoom any `rem` length, so `rem`-sized controls
take more CSS px at small interface sizes and fewer at large ones (#111).
`clientWidth` and `offsetWidth` are zoomed CSS px in both engines. WebKit's
`ResizeObserver` `contentRect` is not (padding is unzoomed), and the rect APIs
differ: `getBoundingClientRect` is zoomed CSS px in WebKit and screen px in
Chrome, while WebKit's `elementFromPoint` takes screen px.
Which properties skip the zoom for `rem` depends on the WebKit version. In
WKWebView on macOS 26.6.2 at UI 11/14/22, `rem` widths scaled (the top bar
buttons were 22/28/44 screen px) but `rem` gaps did not: the gap between
Commands and the right panel button was 6 px and the settings label gaps 8 px
at every size, while an 8 CSS px gap measured 6.28/8/12.56 (#41). Playwright
WebKit 26.4 (Playwright 1.60) reproduces this and, in computed styles, also
leaves `rem` unzoomed in border and outline widths, `outline-offset`,
`translate`, and grid track sizes; WebKit 26.0 (Playwright 1.57) zooms no
`rem` length, and WebKit 27.2 (Playwright 1.65) and Chrome zoom all of them,
so current Playwright WebKit does not show the gap defect.
**Rule.** Size-dependent collapse inside the zoomed UI reads the element's own
`clientWidth` from a `ResizeObserver` callback, as the top bar does; do not use
viewport breakpoints or container queries for it. Set thresholds from widths
measured in Chrome and WebKit at the smallest and largest interface sizes.
Viewport units (`vh`, `vw`) are also resolved differently under body zoom by the
two engines, and refer to the window rather than the region; size against a
measured `clientHeight` instead (`--transcript-height`, #44). The guard in
`use-width-stage.test.ts` rejects viewport units as well as breakpoints.
Write lengths for the properties above in CSS px, not `rem`: gaps use the
`--gap-*` steps in `styles.css`, and the same test rejects a gap utility
without a step and a `rem` gap.

### P-077 — A failed settings load was overwritten by the next save
**Evidence.** `settings.Open` returned defaults with an error for an
unparseable or unreadable `~/.brandy-agent/settings.json`, and the next
`Store.Update` (opening a project, changing the theme, a companion edit)
wrote those defaults over the file. Trust decisions and companions were lost,
the error was visible only in Settings → Diagnostics, and ADR-012's "never
silently overwritten" did not hold. Two brandy processes on one profile also
overwrote each other, because each saved its own in-memory copy.
**Rule.** Never replace a file brandy could not parse without first keeping
its bytes (`settings.json.corrupt-<time>`), and never replace a file it could
not read. Keep the bytes as a copy: moving the damaged file away before its
replacement is written leaves the path empty after a refused change, a failed
write, or a crash, and the next launch seeds settings from the legacy file. Save app settings only through `Store.Update`, which reads the file
again under `settings.json.lock` before every write.
Since settings version 8 the replacement defaults mark companions as
migrated, so companions that exist only in the damaged copy are not moved to
companion files; they stay readable in `settings.json.corrupt-<time>`.

### P-078 — A rename after the summary prefix never reached the session list
**Evidence.** After a rename, the session list and the command palette search
kept the old title for sessions larger than 4 MB. pi appends every
`session_info` record at the end of the file, and the summary scan read only
the first 4 MB, so it kept the last name inside the prefix or the first user
message. The transcript read and pi's `getSessionName` saw the new name.
**Rule.** The title is the latest `session_info` record in the whole file, as
pi reads it; an empty name clears it. A prefix limit applies only to data that
is written once at the start of the file, such as the header and the first
user message.

### P-079 — The open chat and the session list used different title rules
**Evidence.** The store kept a display title in pi's name field: the literal
"New chat" for a new chat, "Forked chat" after a fork, and the last known
name after an extension cleared it or a fork dropped the rename. An open chat
showed a title the file no longer had, in English in the Chinese UI, while the
closed row showed the first user message.
**Rule.** Keep pi's explicit name and the display title apart. Derive the
title in one helper with the list's rule (name, else the first user message in
file order, else the localized "New chat"), and take pi's reported name as
authoritative, also when it is empty.

### P-080 — Shell rules anchored on whitespace missed compound commands
**Evidence.** The privilege rule started at `(^|\s)`, force push ended at
`(?=\s|$)`, and command path tokens started only after whitespace. So
`rm -rf a;sudo ls`, `$(sudo ls)`, `git push -f;`, `cat<~/.ssh/id_rsa`, and
`echo x>>/etc/hosts` passed both Default and the Auto floor. The same review
found AI allows keyed by the grant key (tool and path or command) while the
check judged the whole input, so an allow covered calls it never saw.
**Rule.** A shell word starts after whitespace, `;`, `&`, `|`, `(`, `<`, `>`,
a backtick, or `$(`, and ends at the same characters, `)`, or a quote. Treat
backslash and drive-letter tokens as paths only on Windows. Key any cached
verdict on exactly the input that produced it. Add each bypass to the
`approval policy` table test.

### P-081 — Command rules read raw text, not shell words
**Evidence.** #71: the regex rules missed `\sudo ls`, `"sudo" ls`,
`/usr/bin/sudo ls`, `pkexec ls`, `. <(curl …)`, `curl … | python3`,
`git -C . push -f`, and `git push --mirror`, and asked for
`git push origin feature-fix` (`-f` inside a branch name) and
`git commit -m 'fix: su bug'` (a word in a message). Two security reviews of
a plan that replaced those regexes with parsed rules found seven regressions:
cases main asked for and the parser did not (`echo "x; sudo reboot" | sh`,
`git log -1 --format=%B | sh`, `git -c alias.p=push p -f`, push options with
values, `case` patterns closing a substitution early). The review of PR #74
then broke every evidence kind that looked at parts of a compound command:
`${x:-"}"}" #"` and a carriage return desynchronized comment detection; text
reached `$SHELL`, `/bin/s?`, `awk '{system($0)}'`, and `> x.sh && ./x.sh`
past an executor denylist; git evidence keyed on where a match started
covered `git push origin x && git push ${x}-f` and `GIT_SSH_COMMAND=… git push`.
#75 found that a text command can run text through its own options:
`printf -v 'a[$(sudo ls)]' 1` was silent although bash runs the substitution
in the array subscript, and `rg --hostname-bin <program>` runs a program. It
also found that git takes a unique prefix of a long option while the parser
compared whole names: `git reset --har`, `git clean --for`,
`git push --del origin x`, `git push --mir origin`, and
`git -C . restore --staged --work f` were silent and did the destructive
thing, and `git push --force-w` lost the `force_push` floor. Once the oracle is
the post-change policy it no longer asks for the commands the PR made silent,
so a test that derives the expected suppressed codes from the oracle fails.
#111: plan mode ran the raw patterns without the policy's evidence, so it
blocked `grep -rn shutdown src` while Default ran it. Its redirect pattern
missed `echo x >|f` and `echo x >&f`, and its file-command pattern, anchored
on `(^|\s)` like P-080, missed `echo $(touch f)`, `/bin/mv a b`, and
`ls|tee f`; plan mode allowed all of them. #113: `rg --pre <program>` had no
ask of its own, only no evidence, so `rg --pre sh x .` was silent, and the
program it names escaped the privilege floor (`rg --pre=doas x .`).
#117: Git Bash on Windows runs `rg.exe`, `git.exe`, `SUDO`, and `npm.cmd`; the
POSIX name rules compared names exactly, so `rg.exe --pre sh`,
`git.exe push --force`, and `rm.exe -rf x` were silent. Folding names inside
`walk` also made `NICE.EXE echo "\sudo ls"` text and lost its privilege ask.
#118: plan mode modelled command words and redirections but not options that
write (`sed --in-place`, `curl -o`, `git config k v`, `python3 -c`).
#119: plan mode read POSIX names only; PowerShell cmdlets and their aliases
(`Set-Content`, `Remove-Item`, `ni`, `del`, `sc`) wrote freely, and
`$null = New-Item d` hid the command word behind an assignment.
See P-080 for the earlier word-boundary fix.
**Rule.** Shell parsing only adds risks; main's regex rules keep running on
the raw text. A main ask is removed only with parser evidence of a listed
kind (message, git) when the whole input is one simple command of literal
words, and every removal is listed in `explain().suppressed`. Do not drop an
ask from one part of a compound command, and do not try to list every
program that can run text. Match command names and git options on
split, unquoted words; treat quoted arguments as code unless they are a known
text argument. Check a text command's own options before treating its
arguments as text. Never compare a git long option with `===` in a denylist:
match destructive options by prefix and keep allowlists exact. Plan mode
uses `planWrites()` with the policy's message evidence; the outside-path floor
keeps the raw patterns. Resolve command names with the shell's platform: the
host's platform reaches the policy, plan mode included. Text arguments keep
exact names. A write option of a program that takes abbreviations matches by
prefix; an option that allows matches exactly. An option that runs a program needs its own ask, not
only a lack of evidence. Read redirections from the parser's operators, not
a regex. A PowerShell quoted word is a value, never a parameter; read a
cmdlet's switches only from unquoted words. Plan-only relaxations (text,
null sinks) live in the plan analysis (`analyzeShell(…, plan)`), never in
the data `explain` reads; the floor keeps `Cmd.writes`. The plan analysis
also has its own PowerShell parser branches: `{…}` and `(…)` are argument
words whose commands are read like a substitution's, and `walk` starts after
an assignment (`assignedFrom`); Default parses PowerShell without them, and
any change to them reruns the 0-change `policy-diff` against main. Add each
case to the `shell word rules` tests and keep the
`no regression from main` oracle test green. `internal/bridge/testdata/policy-<sha>.ts`
is never edited in place. A PR that intentionally removes or narrows an ask
adds a new oracle copied from its own post-change rules, named after that
PR's head commit, deletes the old one in the same PR, and lists every removed
ask (command, old codes, new codes) in the PR body, generated with
`bun scripts/policy-diff.ts <old oracle> <new policy>` over the full corpus in
`internal/bridge/testdata/policy-corpus.ts`; the reviewer checks each against
the owner rule that only false asks may go. Keep the expected codes of the
silent table explicit, never derived from the oracle. A PR that only adds asks
keeps the existing oracle.

### P-082 — Error boundaries do not catch handlers or promises
**Evidence.** React error boundaries catch errors thrown while a subtree
renders, in effects, and in constructors. An error in an `onClick` handler or
a rejected promise never reaches them, so a boundary around a region does not
make its actions safe. A region fallback that drops required actions also
strands pi: the approval dock answers a pending extension request, and without
it pi waits.
**Rule.** Catch errors in handlers and async code and show a toast there. The
global `error` and `unhandledrejection` listeners only record. A region's
fallback keeps the actions pi or the user depend on (the approval dock's
fallback keeps Cancel request; a dialog's fallback still closes).

### P-083 — A test press that skips `pointerdown` opens a Base UI menu twice
**Evidence.** Base UI menus and selects open one animation frame after a mouse
`mousedown` and ignore the `click` that ends the press; the ignore depends on
the `pointerdown` that a browser sends first. A test helper that dispatched
only `mousedown`, `mouseup`, and `click` opened the menu at once from the
click and left the frame pending. On a slow CI runner the frame ran after the
next step had closed the menu and reopened it, so the following press toggled
it closed and the menu item lookup failed (PR #79, `Composer.test.ts`).
**Rule.** Press Base UI triggers in tests with `pressWithMouse` from
`frontend/src/lib/test-press.ts`. It sends the browser's event order and
waits inside `act` for the frame the trigger opens on, so no state change is
left for a later step.

### P-084 — A stderr line over the scanner limit stopped the reader and stalled pi
**Evidence.** #98: pi's stderr was read with a `bufio.Scanner` capped at 1 MiB.
A longer diagnostic line made `Scan` fail with `bufio.ErrTooLong`, the loop
ended, and nothing read the pipe again. pi kept writing diagnostics, the pipe
buffer filled, pi blocked in `write(2)`, and every later RPC call timed out
while the session looked hung.
**Rule.** Never stop reading a child's pipe because one line is bad. stderr
uses the same `readRecords` framing as stdout, with a 64 KiB line cap: a
longer line is skipped without being buffered and the tail gets the marker
`[diagnostic line too long]`. Blank stderr lines are dropped from the
200-line crash tail. `TestStderrFloodDoesNotStallPi` and
`TestStderrTailSkipsOverlongLine` cover it.

### P-085 — Status events bypassed the coalescer and overtook the last deltas
**Evidence.** #99: `Manager.Start` queued pi records through the coalescer
but emitted `status` (`starting`, `ready`, `exited`) and `extension-ui`
events directly. Text deltas wait up to 16 ms for the coalescer tick, while
`exited` went out at once, so after a mid-stream crash the renderer received
`exited` before the last text. A `text` event sets `streaming: true` in the
chat store, so the crashed session showed as streaming again. An approval
request could likewise appear before the text that preceded it.
**Rule.** A manager has one ordered delivery path: every event goes through
`coalescer.Push`. Non-record events are flush points: pending deltas are
emitted first, then the event as is. Do not add a second, direct emit path.
`TestMidStreamExitReportsInOrder` and `TestCoalescerFlushesBeforeStatus`
cover it.

### P-086 — `SetLocale` without `SetLanguages` leaves the app in English
**Evidence.** brandy called `mygo.App.SetLocale("zh-Hans")` but never
`SetLanguages` and registers no mygo catalog, so mygo took the app to be
written in English only and `App.Locale()` stayed `en`. The updater window and
the page's `mygo-runtime` `locale()` were English even with Chinese selected.
Separately, `App.tsx` applied the saved language in an effect after `setBoot`,
so the splash and the first boot render were painted in English.
**Rule.** Declare the page's languages with `mygo.App.SetLanguages` before the
first `SetLocale`. Apply the language before the first render: `renderRoot`
reads the shell's `locale()`, and `load()` calls `setLocale` before `setBoot`,
never in an effect. An older brandy reads the `system` language as invalid
and, on its next save, writes `en`, so a downgrade loses the System choice.

### P-087 — A failed start reported `exited` on some runs and not on others
**Evidence.** #15: `Start`'s failure paths closed pi first and removed the
session after. `wait()` closes `done` before it runs the exit callback, so
`Start`'s removal and the callback's removal raced, and the renderer got
`exited` for a failed or cancelled start in about half of the runs.
**Rule.** Remove the session before closing the process, as `Close` and
`closeFile` do, so a failed start never reports `exited`; `Start` returns
the error itself. `TestStartFailsWhenPiNeverAnswers` and
`TestAbortDuringStart` pin it.

### P-088 — Cancelling a call mid-write killed a healthy pi
**Evidence.** #108: `write` treated any end of its context as a stalled
write, so a caller that cancelled while its frame was being written killed
pi and the session reported `exited`. It showed up as a flaky
`TestAbortDuringStart` "cancel" case (#15) when the cancel met the
`get_state` write.
**Rule.** Only a frame still unwritten at its command deadline is a stall.
A caller cancel returns its cause and leaves the frame in flight behind the
write slot; pi still runs the command and its response is dropped. The
stall check is a one-shot timer on the write's own deadline, so it survives
the cancel. `TestCancelMidWriteKeepsPiRunning`,
`TestQueuedWriteHonorsItsOwnDeadline`, and
`TestStalledWriteClosesSessionAtItsDeadline` pin it.

### P-089 — Go and JavaScript trim different characters
**Evidence.** pi trims a companion file's body with JavaScript `trim()`,
which removes U+FEFF and keeps U+0085; Go's `strings.TrimSpace` does the
opposite. A Go reader built on `TrimSpace` gave a different role prompt
than the bridge for the same file, and a prompt length checked in Go
(UTF-8 runes) differed from one counted in UTF-16 units.
**Rule.** `companions.Split` trims with `jsTrim`, JavaScript's whitespace and
line-terminator set, and limits count code points on both sides. The shared
corpus in `internal/companions/testdata/split` is read by both the Go tests
and `bridge.test.ts`; add a case there for every edge found, and keep the
directory out of the formatter and line-ending conversion
(`.gitattributes`, `vite.config.ts`).

### P-090 — ConPTY close misses console processes that are not on conhost's list
**Evidence.** #115, CI run 46969528345: `cancel through pi.cmd` reported
exit 0xC000013A (`STATUS_CONTROL_C_EXIT`) after 15.06 s instead of 32767 at
~10 s, and its console child that ignores the close event was still running.
In 40 passing runs, 7 of 160 Cancel or shutdown cases ended the root at
~5 s instead of ~10 s, as if one process were missing from the list conhost
closes. brandy relied on conhost alone: it sends `CTRL_CLOSE_EVENT` only to
the processes on its console process list and ends the ones that ignore it.
A console process started without a console (`DETACHED_PROCESS`, node
`detached: true`) or with its own hidden console never joins that list and
always survived Cancel. A console client connects during its own startup,
after the parent's `CreateProcess` returned. #127 shows that a child which
connects after conhost began closing survives: a child created suspended
and resumed by the fixture's own close event ran and survived in 78 of 78
cases, each reported after ~15 s with 0xC000013A, the signature of run
46969528345. That the child in run 46969528345 connected late under load is
still a hypothesis. Alternatives: the close event was not delivered or was
skipped while the child was starting; or it arrived before the child's
`signal.Notify`, so Go's default handler let it die at once, which would
explain the ~5 s runs but not the survivor. The fix does not depend on
which one holds.
**Rule.** The login starts in a job assigned at creation
(`PROC_THREAD_ATTRIBUTE_JOB_LIST` next to the pseudoconsole in brandy's own
`CreateProcess`); if that fails, the sign-in does not start. The job allows
breakaway (`JOB_OBJECT_LIMIT_BREAKAWAY_OK`) and has no kill-on-close, so
closing its handle ends nothing. After Cancel or shutdown, once the drain
ends, `finish(true)` ends every console-subsystem process still in the job:
it lists the job, checks each process is still in it (`IsProcessInJob`),
skips images whose PE subsystem is GUI, terminates the rest with
`killedExitCode`, and waits on their handles within `endTreeLimit`. It
remembers every process it handled, by id and creation time (an id can be
reused), and lists the job again while a listing shows a process it has not
handled: a process can start a child and exit on its own before it is
ended (`cmd /c start`). At most 8 passes, then it reports an error. A
process that already exited, or that the sweep skipped as GUI, stays
handled and costs no pass. A process whose image cannot be read is ended:
the job holds only processes the login started. A process the sweep cannot
open is reported only if it is still in the job afterwards; its id may
have been reused by an unrelated process. A normal exit ends nothing. Consequences: a
console process that a browser opened by sign-in starts later is in the job
and is ended on Cancel; if brandy itself crashes, its job handle closes and
the processes keep running, as before the job existed. Tests reproduce the
cases with a `DETACHED_PROCESS` helper and a child created with
`CREATE_SUSPENDED` and resumed when the fixture's own close event arrives,
not with sleeps; the late case accepts both outcomes (the child runs, or
its start fails). It forces the late connect; it does not reproduce the
scheduler race of run 46969528345 deterministically.

### P-091 — On macOS, Ctrl+letter is text editing, not an app shortcut
**Evidence.** #29: the window handler took `metaKey || ctrlKey` as Mod. On
macOS, Ctrl+B in the composer toggled the sidebar, and Ctrl+F and Ctrl+K
were taken too, although WebKit fields use Ctrl+B, F, K, N, O, and T for
Cocoa text editing. The handler did not check Alt either, so AltGr (Ctrl+Alt
on Windows) could fire a shortcut.
**Rule.** Match every app shortcut with `matchesShortcut(e, spec)` from
`frontend/src/lib/platform.ts`, using the spec that `formatShortcut` displays.
Mod is Command on macOS and Ctrl on Windows and Linux, like the native menu's
`CmdOrCtrl`; every modifier must match exactly. The window shortcuts come
from the command table in `frontend/src/app/commands.ts`, keyed by menu
command; the palette hints read it, and `commands.test.ts` checks it against
`menu.go`.

### P-092 — `autoFocus` inside a Base UI dialog breaks focus return
**Evidence.** #29: the command palette (opened with ⌘K) and the model picker,
opened from the composer, returned focus to `body` after Esc, while the
session tree and Settings returned it to their opener. React focuses an
`autoFocus` field when it mounts, before the Base UI focus manager records the
element to return to, so the manager recorded the field, which then unmounted
with the dialog.
**Rule.** Focus a dialog's first field with `initialFocus={ref}` on
`DialogSurface` (precedent: `CompanionDialog`), never `autoFocus`.
`components/dialog-focus-return.test.ts` rejects `autoFocus` in a file that
renders `DialogSurface` and checks that each dialog opened from the composer
returns focus to it on Esc.

### P-093 — An autocomplete's flat item list drifts from its grouped rows
**Evidence.** #29: the command palette renders its rows grouped by first-seen
group, while the actions arrive interleaved (Session, Workspace, Session, …).
Given that flat list as `items`, Base UI Autocomplete moves the highlight in
source order, so Down jumps between groups and Enter can run a row other than
the one the user reached; `CommandPalette.test.ts` fails that way when the
sections are replaced by the flat list.
**Rule.** Pass the groups themselves (objects with an `items` array) as
`items` and `filteredItems`, and render them with `Autocomplete.Group` and
`Autocomplete.Collection`. The keyboard order is then the rendered order, and
each group is labelled by its `GroupLabel`.

### P-094 — A tree item contains its children, so its focus ring needs its row
**Evidence.** #29: in the sidebar tree, a project `treeitem` holds its
`role="group"` of chats, so the global `:focus-visible` outline on the item
draws a ring around the project and every chat under it. Before the tree,
the rows' own controls (the chevron toggle, the trash button) were separate
tab stops with their own names ("Expand project", "Delete …"), two per row.
#16: the axe check then found that a project item's visible text was the whole
group of chats, so its name could not contain it (WCAG 2.5.3, see P-097).
**Rule.** A project item is its own row (`data-tree-row` on the `treeitem`)
and owns its chats' group with `aria-owns`; the group (or the "No chats yet"
`div`) is the row's sibling inside a `role="presentation"` list item. WebKit
(`isValidTree`) turns the whole tree into a generic element, and VoiceOver
loses it, if anything between the tree and its items is not a treeitem, a
group, role `presentation` (it does not accept `none`), or a `div` or `span`
without a role. A chat item contains its `data-tree-row`.
`styles.css` draws the ring on the row in both cases. Name each item with
`aria-labelledby`: a project by its title, a chat by its title and then its
meta. Keep controls inside an item `tabIndex={-1}` and `aria-hidden`, with a
key on the item for their action (Right/Left expand, Delete deletes).
`Sidebar.test.ts` checks the names, the owned group, WebKit's rule for what a
tree may hold, the single tab stop, and the keys.

### P-095 — A virtualized row that holds focus must stay mounted
**Evidence.** #29: the transcript renders only the rows near the visible area.
With focus on a message's Copy or Fork button, scrolling the list with the
keyboard or the wheel moved that row out of the window, the virtualizer
unmounted it, and focus fell to `body`. In `SessionTranscript.test.ts`,
"keeps a focused message mounted when it scrolls out of the window" fails that
way without the range extractor.
**Rule.** The transcript passes a `rangeExtractor` that adds the row holding
focus to the virtualizer's window. It records the row's index and item id on
`focusin` in a ref (no per-row subscription and no extra render) and clears it
when focus leaves the list. The index is only a hint: when the rows shift (a
standalone result row folds into its call), the extractor finds the row by id. The same test bounds the mounted rows to the window
plus that one row.

### P-096 — The ResizeObserver loop notice is not an interface error
**Evidence.** #16: the browser smoke logged
`[ui-error:window] ResizeObserver loop completed with undelivered notifications.`
on some runs while the mock reply streamed. The browser fires this `error`
event with `error === null` when it defers ResizeObserver notifications to the
next frame; nothing threw. `installGlobalErrorHandlers` recorded it like any
error, so it reached the console and the "Recent interface errors" in Copy
details. A trace of `data-layout-stage`, `data-topbar-stage`, and
`data-composer-stage` during the stream showed no stage flipping back and
forth, so it was not a layout feedback loop.
**Rule.** The window `error` handler skips an event only when `event.error` is
null and the message is exactly
`ResizeObserver loop completed with undelivered notifications.` or
`ResizeObserver loop limit exceeded`. Any other message, or the same message
with an error object, is still recorded. `root.test.ts` checks both notices, a
near-miss message, and a real error. If a stage attribute does flip back and
forth, fix that loop; do not widen the filter.

### P-097 — A control's name must contain its visible text
**Evidence.** #16: axe (`label-content-name-mismatch`, WCAG 2.5.3 Label in
Name) flagged six controls on the start page: the companion buttons
(`aria-label="New chat with …"` while they showed the name and description),
the project and chat tree items (named by the title while they showed more),
and the composer's context button (named "Waiting for usage data" while it
showed "0%"). A speech-input user says what they see, which then matches no
name. axe also joins the text of adjacent elements without a space, so
`<span>Code reviewer</span><span>Reviews diffs</span>` reads as
`Code reviewerReviews diffs` and fails even when the name has both parts, and
an avatar's initial letter counts as visible text.
**Rule.** When `aria-label` or `aria-labelledby` replaces a control's content,
the name contains everything the control shows, starting with its label: the
context button's name starts with the percentage, a chat item is named by its
title and meta. Put a space (`{" "}`) between text elements that a name is
built from; flex and block layout ignore it. Show decorative text such as an
avatar initial as generated content (`data-initial` with
`before:content-[attr(data-initial)]`), not as page text. Put the action in a
description instead of the name (the companion button's "New chat"). The
browser smoke runs axe on the start page (`bun run test:smoke`).

### P-098 — Go test fixtures assumed a Unix host layout
**Evidence.** The first `windows-go` run (#12, CI run 47030108248) failed 60
tests whose features work on Windows. JSON fixtures concatenated a path, and
its backslashes made invalid escapes, so a session file had no `cwd`. Trust,
MCP, and pi configuration fixtures stored `t.TempDir` paths as decision keys,
but brandy canonicalizes workspaces, and the runner's temporary directory is
an 8.3 short name (`RUNNER~1`); the same tests fail on macOS, where `/var`
links to `/private/var`, and on Linux with a symlinked `TMPDIR`. `HOME` does
not move `os.UserHomeDir` on Windows. Agent tests created pi's working
directory after the manager, so the directory's cleanup ran before pi was
stopped, and Windows refuses to remove a running process's working
directory. Git integration tests read Git for Windows' system
`core.autocrlf` and found `one\r\n`. Git prints paths with forward slashes.
**Rule.** Write paths into JSON with `ostest.JSONPath`. Packages whose
fixtures store or compare workspace paths call `ostest.UseCanonicalTempDir`
in `TestMain`. Set the home directory with `ostest.SetHome`. A directory a
child process runs in is created before whatever stops that process, or
through a helper such as `agent`'s `workDir`. Git fixtures use an isolated
configuration. Compare paths after `filepath.FromSlash` or `ToSlash`.

### P-099 — A lock directory being removed refuses Mkdir on Windows
**Evidence.** CI run 47030108248: `TestWithLockExcludes` failed with
`mkdir …\settings.json.lock: Access is denied.` Eight writers took the lock
in turn; Windows keeps a removed directory until its last handle closes, and
`Mkdir` of that name meanwhile fails with `ERROR_ACCESS_DENIED`, not
`ERROR_ALREADY_EXISTS`. `WithLock` returned the error instead of waiting, so
a brandy or pi write that met another's release failed.
**Rule.** On Windows, `WithLock` treats `ERROR_ACCESS_DENIED` from `Mkdir` as
a lock that may be releasing and waits for it like a held lock. If it is
still refused at the end of the wait, `WithLock` returns that error, so a
real permission problem is not reported as a busy lock.

### P-100 — An inline Streamdown option re-highlights every code block
**Evidence.** #140: `Markdown.tsx` passed `shikiTheme={["github-light", "github-dark"]}`,
a new array on every render. Streamdown puts its options in a context value
whose `useMemo` deps include each of them, and each highlighted code block
(`HighlightedCodeBlockBody`) has `shikiTheme` in its effect deps. So every
update of a streamed reply highlighted every settled code block again and
re-committed all of its token spans, defeating Streamdown's own block memo.
In a production build the cost per update grew with the number of settled
blocks: 9.4 ms at 10k characters and 19.4 ms at 40k (above a 16 ms frame);
with a stable theme, 4.7 ms and 8.5 ms (`testing.md`, "Recorded
measurements"). `translations` was not a cause: Streamdown compares it with
`JSON.stringify`, not by identity.
**Rule.** Pass `Streamdown` only module-level or memoized values; never build
an array, object, or function for it during render. `components/Markdown.test.ts`
checks that every prop keeps its identity between updates and that settled
code blocks are not highlighted again. The 5–7 s the dev-server smoke run
spends on the mock reply is development React and the surrounding app, not
Markdown (the same reply takes 2.5 s in a production build): measure a
production build before you call a streaming cost real (P-030).

### P-101 — An enabled backup privilege reads past a deny entry
**Evidence.** #12, CI run 47083284556: on `windows-latest`, a deny entry for
`FILE_READ_DATA` on a settings file did not stop `os.ReadFile`, while the
same kind of entry for `FILE_ADD_FILE` on a directory did stop
`os.CreateTemp`. Go opens a file for reading with
`FILE_FLAG_BACKUP_SEMANTICS` (so that directories open too), and the
runner's elevated process has `SeBackupPrivilege` enabled, which grants read
access regardless of the access control list. Opens for writing do not set
the flag.
**Rule.** An access check that must hold for an elevated Windows process
cannot rely on a read deny entry alone. `permtest` turns the backup privilege
off in the process token while it denies access and turns it back on in the
restore.

### P-102 — pi's export_html returns a name relative to its working directory
**Evidence.** #147, and the #21 real-pi test that joined the working
directory itself: pi 1.6.0–1.7.0 `exportSessionToHtml`, called without an
`outputPath`, writes `pi-session-<id>.html` with a bare file name and returns
that name. The file lands in pi's process working directory, not next to the
session file, although pi's JSDoc says "defaults to session directory" and its
RPC documentation shows an absolute path (only for a caller-supplied
`outputPath`). brandy showed the bare name in the "Session exported" notice.
**Rule.** `Manager.exportHtml` resolves pi's result against
`SessionInfo.Cwd` (pi's process working directory) and keeps a result that is
already absolute; never show or open pi's raw export path. A project folder
moved while pi runs makes the joined path stale; that case is not handled.

### P-103 — A large command's encoding spent pi's deadline
**Evidence.** #148: under CPU load,
`TestStalledWriteClosesSessionAtItsDeadline` failed with
`pi prompt timed out after 300ms` instead of the stall (162 of 200 runs with
four busy loops on its core, 200 of 200 with sixteen). `process.call` started
the command deadline and `write` then encoded the 2 MiB frame inside it;
under `-race` the encoding took 54–63 ms on an idle core and 270–378 ms on a
loaded one, so the frame was never sent. `Manager.call` and
`session.fetchState` also set an outer deadline of the same length before
`process.call`, and the earlier deadline wins, so in the app a large prompt on
a busy machine spent part of pi's budget before pi saw a byte. Separately,
when the stall timer killed pi before the caller's deadline acted, the
writer's broken pipe could reach the caller as
`write pi command: write |1: broken pipe` while the exit report named the
stall.
**Rule.** A command's deadline starts after its frame is encoded: it measures
pi, not brandy's CPU. `process.call` encodes the frame and then starts the
deadline from `_timeout`; `Manager.call` and `fetchState` pass the time only
as `_timeout` and set no deadline of their own. The deadline's cause names
the command and wraps `context.DeadlineExceeded`
(`pi prompt timed out after 2m0s: context deadline exceeded`). A write that
fails after pi was killed for a stall reports `errInputStalled`, so the
caller's error and the exit report both name the stall; a frame written in
full stays a success. `TestCommandDeadlineStartsAfterEncoding`,
`TestManagerCommandDeadlineStartsAfterEncoding`, and
`TestStallKillReportsStallToWriter` pin it.

### P-104 — Tool-call argument deltas bypassed the coalescer
**Evidence.** #23: the coalescer merged only `text_delta` and
`thinking_delta`; `toolcall_delta` went down the pass-through branch, so 1000
argument tokens became 1000 IPC events, each one flushing pending text. On the
page, `reduceEvent` built a new live message for every one of them, although
it does not show the arguments, so a `write` or `edit` call streaming a whole
file re-rendered the chat per token. Nothing read `toolcall_delta`.
**Rule.** Every per-token `message_update` sub-type is merged in the
coalescer or not forwarded at all. A merged tool-call delta keeps pi's
`message_update` shape with the last top-level `usage` (left out when pi sent
none, never `null`); pi sends `usage` as an object on every update. The page
skips a store update when an event changes nothing, and compares usage by its
fields, since `normalizeUsage` returns a new object each time.
`TestCoalescerMergesToolcallDeltas`, `TestCoalescerToolcallUsageNeverNull`,
the usage check in `TestAutoTitleRealPi`, and the chat store test "does not
notify for a tool-call delta that changes nothing it shows" pin it.

### P-105 — Superseded palette searches kept decoding every session
**Evidence.** #22: with 150 sessions of about 1.8 MB in one workspace, a
palette query that matched nothing took 4.9–5.7 s on a 2 vCPU development host
(6.7–16.8 s under load), 85% of it in `encoding/json`, which decoded each line
three to four times. `Sessions.Search` took no context and the page passed no
signal, so every debounced keystroke (180 ms) started another full scan while
the superseded ones ran to completion.
**Rule.** An interactive query takes the call's context, and the page aborts
it when a newer query, a closed surface, or another workspace supersedes it
(`.with({ signal })`, as `PiConfig.listModels`). A loop that reads files
checks the context before each read and caps a read (64 KB in `Search`).
Filter raw bytes before decoding JSON, and keep the filter from rejecting a
real match: lower-case into a separate buffer and decode the original bytes;
skip the filter for a query that holds a character JSON escapes (`"`, `\`,
control characters) or U+FFFD; decode a session that holds a real escape of
any other character; and handle the runes outside ASCII that lower-case to
ASCII (U+212A, U+0130). `TestSearchStopsReadingAfterCancel`,
`TestSearchPrefilterNeverRejectsAMatch`, and
`TestSearchDecodesOnlyCandidateSessions` pin it.

### P-106 — An oversized session showed its beginning
**Evidence.** #22: the display read started at the top of the JSONL and
stopped at 128 MB, so a 200 MB session showed its first messages with a
note, never the latest ones. On a 2 vCPU development host it read for 1.55 s,
peaked at 945 MB, and sent 129 MB of JSON to the page.
**Rule.** Read an append-only log from its end, one page at a time, and
bound the first page by entries and bytes, not by the file size. A cursor
into the file holds the offset, the id at that offset, and the header id;
check all three, and that the offset is a line start, before trusting it.
Skip an unterminated final line. Anything the page derives from the whole
history (context breakdown, todos) is sent with the first page, and a view
that covers only loaded entries says so.
`TestFirstPageReadsSameBytesForAnyHistoryLength`,
`TestPagesConcatenateToActiveBranch`, and `TestReadEarlierAfterRewrite` pin
it.

### P-107 — A download can leave the Markdown toolbar hidden
**Evidence.** #219: the Chrome smoke intermittently failed after a successful
Mermaid MMD download. When the download menu closed, the toolbar lost hover
and focus, and the diagram SVG intercepted the full-screen click.
**Rule.** After the download menu closes, hover the diagram explicitly and
wait for the toolbar's computed `opacity` to reach `1` before clicking its
full-screen button normally. Keep the download and full-screen assertions;
do not force the click, sleep, or retry the test.

### P-108 — mygo 0.10 closed a channel from the start when the call carried a signal
**Evidence.** #288: the voice preview failed in the macOS window with
`CallError: mygo: channel closed` for PCM and MP3 alike, while the speech
service answered 200. `api.speak` calls `PiConfig.speak.with({ signal })`
with a `Channel`. In mygo 0.10.0 a call with a signal got a context derived
from the page's (`ipc.go`), and `newChannel` (`channel.go`) took any context
that was not the page's own as a page that navigated away, so the channel
started closed and the first `Send` failed. mygo 0.11 keeps the page's
context apart from the call's and tests the combination
(`TestChannelsOfACancelableCall`); the same change that fixed the preview
upgraded mygo to 0.11.1. The unit tests mock the IPC boundary and the
browser preview has no bridge, so only the desktop window showed it.
**Rule.** A method that streams over a `*mygo.Channel` and is canceled with a
signal needs mygo 0.11 or later. Check every new channel method in the
desktop window before calling it done: no test in this repository runs the
bridge.

### P-109 — A `:has()` guard on every code block restyled the whole streamed reply
**Evidence.** #301: in a production build in Chrome, a streamed 10k-character
reply with a code block per section spent 7.6–10.8 s in style recalculation
over a 17 s stream, about 9 ms for each change of the shown text, and fell
to 30 frames per second. The code block and Mermaid toolbar rules in
`styles.css` (#202) were guarded with `:has(> div > :is(...-actions))`, and
the hover rule added `:not(:hover, :focus-within)` to the same subject. With
those eight rules removed, style recalculation took 0.8–1.0 s and the frames
stayed at 60 per second; computed styles and boxes of every code block,
diagram, and table were the same with the structural selectors that replaced
them. The table rule's `:has(> :first-child + div > table)` did not cost
measurably.
**Rule.** Do not put `:has()` (or Tailwind `has-*` and `group-has-*`) on an
element that repeats inside streamed Markdown, or on an ancestor of it. Use
Streamdown's element order or a data attribute; the browser smoke checks
that every code block and diagram has its header, actions, and body in that
order (`blockLayouts`), so an upgrade that changes it fails there. When you change Markdown CSS,
compare CDP `Performance.getMetrics` `RecalcStyleDuration` over a scripted
stream before and after (`testing.md`, "Recorded measurements").

### P-110 — A deferred Markdown render starved while the reply streamed
**Evidence.** #301: `Markdown` rendered `useDeferredValue(text)`. Each delta
batch (one per 16 ms from the Go coalescer) is an urgent update of the row,
and React restarts an interrupted deferred render from the beginning. Once a
deferred render of the reply took about a frame, it rarely finished: in a
production build streaming a 40k-character reply, the shown text stood still
for 4.4 s in one run and 44 s in another and then jumped,
and in a development build with React commits counted, 216 batches showed
the text change 7 times.
**Rule.** Do not defer a render that the next stream update will interrupt.
Streamed text is revealed by a frame loop that renders synchronously at most
once per frame (`lib/stream-reveal.ts`, ADR-036), so a slow render lowers
the frame rate instead of stopping the text.

### P-111 — A scroll correction after an earlier page was placed by estimates
**Evidence.** #322: loading an earlier page from the middle of a chat moved
the view down by one or two turns (Chrome, dev:web: from `scrollTop` 366 to
2221, top row "Earlier answer 3.2" to "Earlier answer 3.3"). A layout effect
moved the offset by the old first row's shift with `virtualizer.scrollToOffset`.
By then the virtualizer had picked the rows to render at the old offset, and
the offset it holds changes only when the scroll event reads the write back.
Until then it skips its own correction for a row measured at other than the
estimate, so the new rows above the view shrank from 120 px to their height
and the content slid up under the view. The stale offset also left the window
at the first row, which loaded the next page, and the next (all pages from
one scroll to the top).
Under reduced motion the view still moved by about a page: the rule in
`styles.css` gives every element a 0.01ms transition of every property, so
the list height and the row positions changed a frame late, and the anchored
scroll write was clamped to the old height (`scrollTop` 1963 written, 1770
kept, the list growing from 2546 to 4251 px a frame later). With those
transitions gone, a reply that settled while followed lost following in 3 of
10 runs with an earlier page loaded during the stream: the list shrank
(3162 px), layout clamped the offset to the lower bottom, and the list grew
again (3307 px) before the clamp's scroll event, so `bindTranscriptViewport`
compared the clamped offset with the new bottom and took it for the reader
scrolling up. The 0.01ms transitions had hidden the race.
**Rule.** Keep a row in place across an insert above it with the
virtualizer's anchoring (`anchorTo: "end"`), which moves its offset before it
picks the rows, not with a scroll write after the render. `anchorTo: "end"`
also pins the bottom on every resize while the view is at the end, which
turns the follow glide into jumps; `scrollEndThreshold: -1` turns that off
(the browser smoke "glides to new lines of a streaming reply while following
it" fails without it). The list and its rows have `transition-none`, so no
transition delays their height or position. The transcript reads the offset
after every commit (`contentChanged()`), so a clamp is seen against the bottom
it was clamped to, before the list can grow again. The scroller has
`overflow-anchor: none`: Chrome's native scroll anchoring also moved the
offset when content inside a row changed, outside the binding and the
virtualizer, and a followed stream with an earlier page loaded lost
following in 3 of 30 runs (0 of 30 without native anchoring); without the
earlier page, main lost it in 2 of 40 (0 of 30 now). The cost: content that
grows above the view inside the row crossing its top edge (a Thinking block
opened there) now moves the view's content down, since the virtualizer only
corrects rows wholly above the view. A test of the anchoring needs
rows whose height differs from `estimateSize`; with equal sizes the estimate
is the measurement and any correction passes. Run it with reduced motion too.

### P-112 — The lock wait ran out on brandy's own writers
**Evidence.** CI run 53084671817: `TestConcurrentProviderSavesKeepAll` failed
on Windows after 2.21 s with `models.json: file is in use by another process;
try again`. Ten saves in one process polled for the same lock directory, so
the 2 s meant for another process's write also covered the turns of brandy's
own saves. Four writers that each hold the lock longer than the wait
reproduce the error every time. A failed removal of the lock directory was
also ignored, which would leave the lock in place until it is stale (30 s);
the CI log does not show whether that happened in this run.
**Rule.** Writers in one process queue on a mutex per lock path before they
take the lock directory; the wait and `ErrLocked` are for other processes
(and for a lock directory that could not be removed). The release tries again
for a moment when the removal is refused. While another process holds the
lock, queued writers each wait their own 2 s in turn. The function under
`WithLock` must not lock the same path again, and the main thread must not
wait for a holder that calls back into the main thread.
