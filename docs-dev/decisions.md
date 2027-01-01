# Decisions

[English](decisions.md) | [简体中文](decisions.zh.md)

Status: **accepted 2026-11-22** after the round-1 grilling answers (all A).
The Q6 extension-conflict constraint applies to ADR-008, ADR-009, and ADR-010.

Format is a lightweight ADR: context, decision, consequences, alternatives.

---

## ADR-001 — Talk to pi over RPC, not the SDK

**Context.** We need real extension/package/skill compatibility and process
isolation. The SDK is TypeScript-only and requires reimplementing pi's resource
loader, auth, and extension UI bridge. RPC is documented and stable within pi 1.x.

**Decision.** Spawn `pi --mode rpc` per open session. Speak strict JSONL over
stdin/stdout. Correlate commands by ID. Treat stderr as diagnostics only.

**Consequences.** pi applies its usual extension loading rules to the brandy
profile, not the terminal pi profile. A pi crash does not kill the app. RPC's
UI subset is a hard limit; we surface it. We depend on an installed compatible pi.

**Alternatives.** SDK in a bundled Node process (pi-agent-desktop, ThinkRail);
rejected for version coupling, process weight, and extension UI duplication.
Reimplementing pi (rejected outright).

---

## ADR-002 — mygo webview shell, not native UI

**Context.** The product needs Markdown, syntax highlighting, diffs, virtualized
transcripts, accessible dialogs, and rapid UI iteration. mygo can host a web
frontend in the system webview with a ~10 MB binary, or draw native UI in Go.

**Decision.** Use mygo's webview window with a Vite/React frontend. Use a hidden
inset title bar and native menus. Use mygo's native APIs for dialogs, menus,
notifications, shell integration, and window chrome.

**Consequences.** Small shell, no bundled browser, web ecosystem available.
Total footprint includes WKWebView helpers. We must sanitize all rendered
Markdown and never load third-party HTML into a trusted page.

**Alternatives.** mygo native UI (too much bespoke UI work; no web ecosystem);
Electron (heavy); Tauri (not the requested framework).

---

## ADR-003 — One pi process per open session, kept alive

**Context.** Users expect parallel chats and background work. pi sessions are
cheap to resume but expensive to cold-start (1.5 s with many extensions).

**Decision.** Spawn one pi process per open session. Keep it alive while the app
runs. Switching chats never stops a run. A "Sleep" action stops one; closing the
app stops all. Cap live sessions at 6 by default, with a clear warning.

**Consequences.** Memory grows with open sessions (pi is the heavy part). Background
completions and approvals work. We must handle process exit and resume carefully.

**Alternatives.** One active process (loses background work); one process per
workspace (pi has no multi-session runtime in one RPC process).

---

## ADR-004 — App-owned project trust before spawn

**Context.** In RPC mode pi's trust context has `hasUI: false`; project-local
extensions/settings do not load and no prompt appears. Reproduced.

**Decision.** The app reads `~/.brandy-agent/agent/trust.json` and detects trust-requiring
resources. If undecided and resources exist, show a native/web trust dialog
listing what will load. Persist the app's decision. Pass `--approve` only when
trusted; otherwise pass nothing. Never write pi's `trust.json`. Re-prompt if the
project's trust-requiring resources change.

The session manager, not the renderer, decides `--approve`: `Agent.Start`
resolves the stored decision for the canonical working directory. A trusted
decision stores a fingerprint of the trust-requiring resources (names, file
paths, sizes, contents up to 8 MiB, then size and modification time, and symbolic
link targets; linked directories are walked, each real directory once, up to
20,000 entries). Any difference, including a removed or edited file, makes the
project undecided again and the dialog says what is there now. A trusted
decision saved before fingerprints existed, and a pi `trust.json` approval the
first time brandy sees it, are adopted with the current fingerprint without a
prompt; later changes re-prompt. An explicit denial stays denied when resources
change. brandy's own edits to the project's `.pi/mcp.json` refresh the
fingerprint only if it still matched before the edit.

**Consequences.** Terminal pi trust records do not carry over. A brandy trust
decision is not written back to pi's store. The app must restart a session after
a trust change. Once adopted, a pi approval is brandy's decision; later edits to
pi's record no longer change it. Any edit to a trusted resource, including one
made by the user, asks again. Content past the 8 MiB read bound is compared by
size and modification time only, and entries past the 20,000-entry walk bound
are not compared.

The same decision also gates Git; see ADR-021.

---

## ADR-005 — pi owns data; app owns UI state

**Current scope.** Personal data is no longer shared with terminal pi. ADR-020 defines the current write boundary. See [Profile and data ownership](architecture.md#profile-and-data-ownership).

**Original context.** pi session JSONL, auth, models, settings, and packages
were shared with the CLI. Writing them behind pi's back risks corruption and incompatibility.

**Original decision.** Never write pi session JSONL, `auth.json`, `models.json`, or
`settings.json`. Use pi commands for mutation (prompt, fork, rename, compact,
install, auth). Read session JSONL only for a display cache. App state lives in
`PathUserData` (recent workspaces, trust decisions, UI preferences, permissions).

**Consequences.** The app stays compatible with pi's session format. Some actions
require a session restart. Delete session via trash after closing the process.

**Alternatives.** Direct JSONL editing (fragile, breaks branch/compaction
invariants); direct auth writes (security and format risk).

---

## ADR-006 — Fast transcript from JSONL, pi as authority

**Context.** `get_messages` for a 243-message session was 566 KB and took ~1.5 s
including pi startup. Blocking first paint on it feels slow.

**Decision.** On open, read the session file's active branch in Go and send a
display transcript immediately. Start pi in parallel. Live events update the
display. `get_messages`/`get_state` reconcile model, usage, and any divergence.
The display cache is never used for model context.

**Consequences.** Sub-150 ms transcript paint for typical sessions. We must
implement branch/compaction-aware display parsing and tolerate partial data
while pi starts. Divergence is corrected by pi's authoritative messages.

**Alternatives.** Wait for `get_messages` (simple, slow); parse only on demand
(slow first scroll).

---

## ADR-007 — Delta-only streaming with a 16 ms coalescer

**Context.** Sending cumulative assistant snapshots per token is O(n²) in bytes
and CPU (PI-Desktop ADR 0242). Token rates can exceed display frame rates.

**Decision.** In Go, coalesce `message_update` text, thinking, and tool-call
argument deltas per message and content block, flush on a 16 ms tick, and
flush immediately before any other event from any session (tool events, message
end, abort, error, status, and extension UI), so other events can raise the
delta rate. A merged
tool-call delta keeps pi's `message_update` shape (#23). Send only deltas plus authoritative
`message_end`. The UI appends to the live message and replaces it at end.

**Consequences.** Linear wire cost, smooth rendering, order preserved. The
frontend must handle reset/replacement events (provider retries/edits).

**Alternatives.** Coalesce in the renderer (too late; serialization already
happened); send full snapshots (rejected).

---

## ADR-008 — Bundled bridge extension, namespaced and CLI-loaded

**Context.** RPC lacks tree navigation, a plan-mode switch, and a place to make
approval decisions. Loading our logic as a project extension would require trust
and pollute the user's package list.

**Decision.** Ship a small `brandy-agent-bridge` pi extension embedded in the app binary,
written to app data on version change, loaded with `-e` for every pi process.
It registers namespaced commands (`brandy-agent-navigate`, `brandy-agent-plan`), listens to
`tool_call` for approvals, and publishes usage/status via `setStatus`. It never
writes pi data. Project trust remains app-owned.

**Consequences.** Fills RPC gaps without installing anything globally. The
bridge must track pi's extension API within the supported version range and
degrade gracefully if a feature is missing.

**Conflict rules (Q6).** Commands are namespaced `brandy-agent-*`; the bridge never
registers a `todo`, `ask_user_question`, `plan`, or `subagents` tool/command.
It must not remove or rewrite user packages. If an existing plan command is
detected, the app surfaces it rather than claiming ownership.

**Alternatives.** Install a global package (visible/persistent, harder to
version with the app); fork pi (unmaintainable).

---

## ADR-009 — Plan mode as a first-class app mode

**Context.** Claude Code/Codex users expect a plan-first workflow. pi omits plan
mode by design; extensions exist but are not installed for everyone.

**Decision.** A composer toggle enters Plan mode. The bridge extension switches
the active tool set to read-only built-ins (plus read-only extension tools where
known), injects plan instructions through `before_agent_start`, and blocks
mutating tools. The model writes the plan in chat. "Approve plan" exits plan
mode and sends an execution instruction. Mode persists in a custom session entry
and is reflected in the UI.

**Approval flow (#35).** The bridge decides which reply is the plan: the last
message on the branch is a finished assistant reply with text, the last
`brandy-agent-plan` entry before it is `{plan:true}`, neither a plan entry nor
a `brandy-agent-plan-execute` message follows it (another extension's custom
message does not count), and plan mode is on. It publishes that entry id as the
`brandy-agent:plan-candidate` status on `agent_end`, `session_start`,
`session_tree`, and the plan command, and clears it when a run starts. The page
shows the approval card from that status while the session is idle.
`/brandy-agent-plan approve <entryId>` runs the same check: when plan mode is
already off it does nothing (a repeated request); when the id is not the
current plan it only warns; otherwise it turns plan mode off (`{plan:false}`)
and calls `pi.sendMessage` with a `brandy-agent-plan-execute` custom message
(`details.planEntryId`, `triggerTurn: true`). That message records the approval
in the session and starts the run in the same session, so the plan, the
explored context, and the cache carry over. The permission mode is not changed:
it applies to the run as it would to any other. pi saves the message and starts
the run in the background and reports a failure itself, so nothing is rolled
back: a model or sign-in error shows as the reply with the approval recorded;
a failure while pi prepares the run (compaction or a `before_agent_start`
handler) leaves plan mode off, saves no message, and runs nothing. Restoring
plan mode on `session_start` no longer appends an entry, so opening a session
does not write to it and does not hide its plan.

**Plan review (#303).** Edit plan… on the card opens a dialog with the plan
reply's text, a notes field, and the session's model list. The plan reply is
never changed (ADR-005): an edited plan and the notes travel as
`/brandy-agent-plan approve <entryId> <JSON>` (`{plan?, notes?}`, sent only
for fields that changed), and the bridge appends them to the execute
message's model input ("follow this edited plan instead of the plan above")
and keeps them in its `details`, which the transcript shows under the
approval marker. The bridge runs the same candidate check first and approves
nothing when the JSON cannot be read or holds a key other than `plan` and
`notes`, so a renamed field never drops the user's edits. With no change the command and the
message are the same as a plain approval. A chosen model other than the
current one is switched first through `set_model`, exactly as the model
picker does (this chat, and saved as the personal default); if pi refuses it
or reports another model, the approve command is never sent. A switched model
is not switched back when the approval that follows only warns (the plan
changed). It is a dialog, not an expanded card: the dock does not cover the
transcript, and a long plan needs the 900 px body that scrolls while the
footer stays; it follows the Compact with focus… precedent of a one-step
action beside a dialog for the variant. The draft lives in the app, keyed by
the chat and the plan entry, so Esc keeps it for the same plan. The card's
Approve and start remains the one-click path, and neither surface has an
approve shortcut. A model switch inside the bridge (`pi.setModel`) was not
used: the page's existing `set_model` path already reports errors, refreshes
the session's model, and saves the default.

**Consequences.** Safe exploration and explicit approval. Bash is still powerful;
in Plan mode mutating bash commands are denied/asked. Plan mode is not a security
boundary; approvals and the OS remain the boundary.

**Conflict rules (Q6).** Our command is `brandy-agent-plan`, not `plan`. If `get_commands`
shows an installed plan-mode command, the UI offers that instead of pretending
our toggle controls it. We never disable the other extension.

**Alternatives.** No plan mode (parity gap); a separate planner agent/model
(heavy, contrary to pi's one-session model).

---

## ADR-010 — Smart approvals, optional and extension-aware

**Context.** pi has no built-in permissions. Users may already run a guard
extension (this machine has `cc-safety-net`). Asking twice is bad UX; asking
never is unsafe.

**Decision.** Each session has a permission mode: Default (`smart`), Auto
(`auto`, an AI check may approve flagged calls; ADR-026), or Full access
(`allow`, no built-in approvals). Settings hold only the mode new sessions start
with; a session saves its own mode in its file and keeps it across restarts,
forks, and clones (#50). Ask all was removed; a stored `ask` loads as `smart`.
Use brandy approvals and guard detection form a separate gate (`on`/`off`) fixed
at spawn; Full access is a mode, not a gate. A change to Use brandy approvals
applies to sessions started afterwards and is never pushed to a running session
(#24). The permission mode applies only in sessions started with approvals on;
to turn approvals on for an open session, close and reopen it. Switching a
session to Full access, or making it the default, asks for confirmation every
time. Smart auto-allows edits/writes inside the workspace and read-only tools
unless their path or `grep` glob targets a sensitive file or credential
directory; asks for destructive/out-of-workspace/privileged bash,
out-of-workspace edits/writes, sensitive paths, and unknown risky tools. Reads
outside the workspace do not ask, because pi loads skills and docs from there.
Requests stay pending until answered (no auto-deny; the Auto check only allows
or asks). Grants can be once or for the session; an exact project-local package
command can also be always allowed in a trusted project (ADR-043). Detect known guard extensions
and offer to disable our guard for that setup. The policy is enforced by
`brandy-agent-bridge` in pi, not by the renderer.

**Consequences.** Useful safety without constant prompts. Heuristics are not a
sandbox; document that clearly. Users can opt out. We must not double-prompt
existing guard setups.

**Conflict rules (Q6).** Detect known guard packages when the profile's
`settings.json` `packages` lists them, matched by pi package identity (npm name
without version; Git URL or local path by last segment; entries with
`extensions: []` excluded). Installed but unlisted packages and similar names do
not count. Whether a listed guard is active in a session is not observable, so
detection is configuration-based. When one is present, the app guard defaults to off for that workspace and the
UI says which guard is active. Enabling ours is explicit. Our bridge does not
block a call another guard already blocked, and it does not duplicate a prompt
for the same tool call.

**Alternatives.** Pi-native autonomy (no prompts); ask-for-everything (noisy);
OS sandbox only (out of scope for v1).

---

## ADR-011 — Frontend stack

**Context.** We need a polished, accessible, high-performance UI with a small
team-sized codebase.

**Decision.** React 19 + TypeScript + Vite. Tailwind CSS v4 with design tokens.
**Base UI** primitives, styled with generated shadcn-style components; AI
Elements message/trace/attachment/marker components adapted to Base UI. Zustand
for session/UI state. `@tanstack/react-virtual` for the transcript, with dynamic
row measurement and a pinned-end scroll model. **Streamdown** for
Markdown with its official code (Shiki), KaTeX math, CJK, and Mermaid plugins.
`diff` for patch parsing. Lucide icons.

**Consequences.** Fast iteration, accessible primitives, good ecosystem. The
Markdown renderer is a lazy chunk (1.75 MB, 580 KB gzip) with a 634 KB main
chunk (198 KB gzip). Production builds omit source maps. The transcript is
memoized per row and virtualized; streaming Markdown renders at most once
per frame, and a delta renders only the transcript (ADR-036).

**Alternatives.** Radix plus a second primitive layer (rejected: two design
systems); hand-rolled Markdown (rejected: table/math/diagram/code maintenance);
Svelte/Solid (smaller runtime, smaller ecosystem); native UI (rejected);
Electron renderer conventions (not applicable).

---

## ADR-012 — Local-first persistence, JSON not SQLite

**Current scope.** Application settings now live in `~/.brandy-agent/settings.json`. The JSON persistence model is unchanged. A file that does not parse is copied to `settings.json.corrupt-<time>` before defaults are written, and a file that cannot be read blocks writes (ADR-023, P-077). See [Profile and data ownership](architecture.md#profile-and-data-ownership).

**Context.** App state is small: recent workspaces, trust decisions, UI prefs,
permission policy, window layout. Session history belongs to pi.

**Original decision.** Store app state in versioned JSON files under `PathUserData` with
atomic writes and a file lock. Cache session index metadata keyed by file
mtime/size. No database dependency in v1.

**Consequences.** Easy to inspect and back up; no migration framework needed.
Rewriting the whole file is fine at this size. A corrupt file falls back to
defaults and is reported, never silently overwritten.

**Alternatives.** SQLite (extra dependency for little gain); pi's settings
(mixing app and agent config).

---

## ADR-013 — Performance budgets are acceptance criteria

**Context.** "Performance excellent" is not testable as an adjective.

**Decision.** Budgets:

| Metric | Budget |
|---|---|
| Window visible (warm launch) | < 700 ms |
| First transcript paint, 1k-message session | < 150 ms |
| Streaming UI frame cost | < 8 ms typical, no full-transcript re-render |
| Idle app footprint excluding pi | < 120 MB physical |
| Idle CPU | ~0% |
| App bundle excluding pi | < 30 MB |
| Session switch (cached) | < 100 ms |
| Session list title scan, 64 MB file without a tail rename (warm) | < 50 ms |
| First history page (warm): the page plus the bytes since the latest compaction and todo set; a session with no todo set walks to the root (ADR-031) | < 150 ms |

Measured on the delivery machine. Regressions are recorded in `testing.md`.

**Consequences.** Drives architecture (fast JSONL, delta coalescing,
virtualization). We measure before claiming.

**Alternatives.** "Best effort" (rejected; not verifiable).

---

## ADR-014 — macOS-first, cross-platform code

**Context.** The delivery machine is macOS arm64. mygo supports macOS, Windows,
Linux. Full QA on three platforms is out of scope for the first version.

**Decision.** Ship and verify macOS arm64. Keep all platform-specific code behind
small helpers (paths, login shell, open/reveal, trash). Keep Windows/Linux builds
compiling when practical, document them as untested. No macOS-only assumptions in
the frontend beyond modifier keys.

**Consequences.** A credible first version without pretending cross-platform QA.
Windows/Linux get a follow-up hardening pass.

---

## ADR-015 — English and Chinese UI, following the OS by default

**Context.** The product is open source and aims beyond one user; the requester
writes Chinese. Claude Code/Codex are English-first.

**Decision.** Ship English and a Chinese locale (`zh`). A new profile follows
the operating system: the first OS language brandy supports decides; Chinese
(any script or region) gives `zh`, otherwise English. Settings offers System,
English, and 中文; an explicit choice wins. Existing profiles keep the
language they showed before System existed. Keep the main shell/dialog strings in `lib/i18n.ts`, keyed by the
English source text, with a `t()` lookup and `{name}` placeholders. The root
subscribes to locale changes so non-React memoization does not freeze copy.
Native shell/updater language follows the same resolved language via
`mygo.App.SetLanguages("en", "zh-Hans")` and `mygo.App.SetLocale`. The display name is `brandy`. Build identity is separate
from display text; see [Build and release](release.md) for the package name,
app identifier, and version source.

**Consequences.** Chinese users get a translated shell, settings, onboarding,
MCP/worktree managers, and extension dialogs. Tool output, server names, model
names, and code remain as the tool produced them. Native menu labels come from
the Go table `menuZh` in `menu.go`, keyed by the English label and checked
against `lib/i18n.ts` by `menu_test.go`; the menu is rebuilt on
`mygo.App.OnLocaleChanged`. mygo's zh-Hans catalog is imported for role items
and dialog buttons, and the macOS bundle declares `CFBundleLocalizations` so
AppKit's own items follow the app's language from the next launch. The
dictionary is additive; new English copy falls back safely.

**Alternatives.** Chinese-first (narrower); English-only hardcoded strings (makes
later i18n expensive); a full message-catalog build step (overkill for one
additional locale); mygo catalogs for the menu only (a second catalogue, an
unused generated TS module, and installer and desktop-entry side effects).


---

## ADR-016 — One visual system from AI Elements and shadcn, not two

**Context.** The first UI was a set of bespoke React components. It looked
coherent but reimplemented message bubbles, attachments, collapsibles, menus,
dialogs, and toasts, and it had no Markdown table/math/Mermaid support. Adding
shadcn's registry components alongside the handwritten layer would create two
design systems and duplicate primitives.

**Decision.** Adopt the shadcn generated component surface on top of Base UI,
and use AI Elements composition for messages, bubbles, traces, attachments, and
markers. Keep one token vocabulary: app foreground (`fg`), secondary text
(`subtle`), tertiary text (`faint`); shadcn's `muted` is a surface, never text.
Use Streamdown for prose with its official code (Shiki), math, CJK, and Mermaid
plugins. Keep custom surfaces only where they carry product-specific behavior
(tool cards, diff view, approval dock, changes panel).

**Consequences.** Consistent accessibility and focus behavior; fewer bespoke
components. The generated registry files are app code and are reviewed like it.
The Markdown chunk and its official plugin dependencies are lazy; Shiki grammar
chunks load on demand. `components.json` is not used because the components are
copied, not generated at build time.

**Alternatives.** Keep the bespoke layer (more code, weaker accessibility);
Radix (a second primitive runtime next to Base UI); replace every component
including tool cards (would erase product-specific density and behavior).

---

## ADR-017 — TanStack Virtual for the transcript; exact latest dependencies

**Context.** The transcript uses dynamically sized rows: Markdown tables, code
blocks, tool output, images, and streaming text change height after mount.
`react-virtuoso` handled this, but the project standardizes on TanStack for
virtualization and the dependency needed to be removed. The repository pins
direct dependencies exactly and had no git history.

**Decision.** Use `@tanstack/react-virtual` with `useVirtualizer`:
`measureElement` for dynamic row heights, `getItemKey` tied to transcript IDs,
`overscan: 8`, and `paddingStart`/`paddingEnd` for the old header/footer
spacing. TanStack measures rows and maintains the visible window. The transcript
viewport owns follow intent. A `ResizeObserver` handles appended rows, late
Markdown/Shiki/image growth, and viewport resizing through the same follow path.
Scrolling more than 100 px from the bottom releases the pin and shows the
scroll-to-latest button. A pointer press or a selection in the transcript
suspends automatic following without changing that intent.

Direct dependencies are pinned to exact versions in `package.json`; the lockfile
is committed. Updating a direct dependency updates the lockfile and requires a
typecheck, tests, production build, and the relevant browser surface check.
KaTeX is a direct dependency for its CSS. A `package.json` override pins every
transitive KaTeX (`@streamdown/math`, `rehype-katex`, `micromark-extension-math`,
`mermaid`) to the same version, so the markup and the CSS always match; the
override is `$katex`, so it follows the direct dependency. Math is part of the
browser smoke.

**Consequences.** The transcript renders only the visible window plus overscan
(300-row harness: 16 mounted rows, bottom distance 0), so long sessions no longer
mount every row. The app keeps its existing streaming behavior without
Virtuoso. The package no longer ships `react-virtuoso`.

**Alternatives.** Keep Virtuoso (rejected: requested removal and two
virtualization stacks); hand-roll windowing (rejected: dynamic measurement and
scroll anchoring are hard to make reliable); fixed-height rows (breaks Markdown,
images, and tool output).

---

## ADR-018 — Official Streamdown plugins for code and Mermaid

**Context.** The Markdown surface needs syntax highlighting and Mermaid
diagrams. PiS had wrapped Pele for Mermaid and considered a bespoke Shiki
highlighter to cut language chunks. Streamdown already publishes supported
`@streamdown/code` and `@streamdown/mermaid` plugins with lazy grammar loading,
controls, error handling, and a tested integration surface. Maintaining custom
renderers duplicates that work and drifts on styling and streaming behavior.

**Decision.** Use `@streamdown/code` and `@streamdown/mermaid` directly in the
Streamdown `plugins` map. Do not import Pele or Shiki into application code and
do not maintain a custom code-highlighter. App CSS is scoped to the Markdown
surface, including the [compact control overlays](ux.md#components). Use
`createMathPlugin({ singleDollarTextMath: true })` and `@streamdown/cjk` as before.

**Consequences.** The Markdown dependency is lazy; code grammars are lazy
chunks fetched only when a language appears, and Mermaid loads its renderer only
when a diagram appears. The package includes the official plugin assets instead
of a hand-trimmed grammar set; this is the supported optimization boundary. Do
not "optimize" by forking the plugin or deleting grammar chunks, because that
breaks arbitrary code fences. Removing Pele also removes its theme bridge and
custom error fallback.

**Alternatives.** Keep Pele plus `@streamdown/code` (two diagram/highlighting
stacks); custom Shiki highlighter (smaller grammar set but unsupported and more
code); no highlighting (worse readability).

---

## ADR-019 — Remote Markdown images load in the transcript

**Context.** Assistant output and imported sessions can contain Markdown images.
Streamdown hardens raw HTML, `javascript:` links, `data:` images, and `file:`
images, but it loads `http(s)` and protocol-relative image sources directly.
Blocking them would break screenshots, diagrams, and provider-hosted images that
users expect to see; proxying them would add a network service to a desktop app.

**Decision.** Keep remote image loading. Do not add an image proxy or a
per-image prompt. Links still require a click because the app intercepts anchor
navigation, but images are not links. `data:` and `file:` images stay blocked by
the renderer; tool and attachment images are separate, trusted `data:` elements.

**Consequences.** A model reply or a transcript from another machine can make
the webview request a remote URL, which reveals the user's IP and can probe
services reachable from the machine (for example `http://127.0.0.1:...`). This
is an accepted usability tradeoff, not a sandbox guarantee. Users who need a
strict network boundary must use the OS, a container, or a VM. Record new image
behaviors here before changing the renderer.

**Alternatives.** Block remote images (breaks common screenshots and provider
URLs); proxy every image (new service and attack surface); render images as
links (extra click for every diagram).

---

## ADR-020 — Write pi's configuration from the GUI

**Context.** PiS inherited models, providers, skills, extensions, packages, and
MCP servers by running pi, but the user could only see the parts already shown
in a session. The only way to change defaults, add a compatible provider, or
review discovered resources was to edit pi's JSON files or run pi's terminal
`config` UI. The previous boundary said PiS never writes pi's model
configuration. Users asked for the same configuration workflow in the app.

**Decision.** Let brandy read pi's personal configuration in `~/.brandy-agent/agent/` and
write `settings.json` and `models.json` only after an explicit save in the Pi
configuration dialog. `mcp.json` keeps its existing flow. Writes are atomic,
keep fields brandy does not edit, and run only on user actions. Defaults, custom providers and models,
skill and extension paths, and package sources are editable. Package sources
are declarations; pi installs them at session start. Stored provider keys are
written to `models.json` and never returned to the page; `Inspect` reports only
whether a key exists. brandy still never writes `trust.json`, `auth.json`, or
session content.

A fingerprint of the user-level configuration drives a confirmation banner.
Saving a change records the new fingerprint, so the banner does not repeat
until an external edit changes the configuration.

**Consequences.** The write boundary is wider than before and must stay
explicit: every new write needs a user action, a copy-safe merge, and a test.
Before project trust, brandy lists project-local declarations but does not read,
edit, or traverse them. pi loads them only after trust. A custom provider key
passes through the renderer once when the user types it. The key is never stored
in brandy settings, returned by `Inspect`, or logged.

**Alternatives.** Stay read-only and deep-link to the files (rejected: no GUI
configuration); embed pi's terminal `config` UI (rejected: interactive TUI
inside a webview adds a terminal emulator for one screen); let users edit JSON
in the app (rejected: validation and scoped writes are harder to get right).

---

## ADR-021 — Git runs only in explicitly trusted repositories

**Current scope.** Staging and commit (ADR-042) run through the same gate and `run`; commit adds its own hardening for signing and maintenance.

**Context.** Repository configuration names programs that git runs on its own:
`core.fsmonitor` on any index refresh, hooks such as `post-index-change` from
`status` and `post-checkout` from `restore` and `worktree add`, and diff
textconv drivers (`--no-ext-diff` does not turn textconv off). brandy ran
`git status`, `diff`, and `ls-files` as soon as a folder was opened, before the
trust dialog, so opening a downloaded archive or someone else's repository ran
its commands.

**Decision.** brandy starts no git in a project until the user trusts it.

- **Git trust is separate from `Effective`.** `trust.Info.GitAllowed` is true
  only for an explicit decision: the user trusted the folder in brandy, or pi's
  `trust.json` approves it or an ancestor, and the approved resources are
  unchanged. A folder treated as trusted only because it has no pi resources
  keeps `Effective` (pi loads nothing there) but does not get Git. Trusting such
  a folder records the fingerprint of its (empty) resources, so resources added
  later ask for a new review of both.
- **Repositories are found without git.** `workspace.FindGitRepo` walks up the
  way git does and applies git's validity test (HEAD, searchable `objects/` and
  `refs/`); a `.git` file that is malformed or names an invalid directory stops
  the search, as it stops git. It names the repository and, for a linked
  worktree or submodule, the shared Git directory that holds the configuration.
  If it misses a repository, brandy shows "Not a git repository" and runs no
  git. `run` removes `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`,
  `GIT_INDEX_FILE`, and `GIT_OBJECT_DIRECTORY`, so git finds the same
  repository.
- **The trust key is the workspace.** Trusting a project trusts the repository
  that contains it; the dialog names that repository. A pi `trust.json`
  approval of a parent such as `~` allows Git in every repository below it. A
  subfolder of an untrusted repository needs its own decision.
- **Worktrees created in brandy inherit trust.** After `git worktree add`,
  brandy records the source project's approved snapshot for the new path,
  never overwriting a decision already stored there. A checkout whose pi
  resources differ from the approved ones opens as changed and asks again. A
  worktree created elsewhere, or a folder opened by hand, asks like any project.
- **One hardened entry point.** `internal/gitx/run.go` is the only non-test
  code that starts git (a test parses the module to enforce it). Every command
  gets `-c core.fsmonitor=false -c core.hooksPath=<null device>`, `diff` gets
  `--no-textconv --no-ext-diff`, and the environment keeps literal pathspecs,
  disables terminal prompts, and, except for `worktree add`, sets
  `GIT_NO_LAZY_FETCH=1`. `Files` lists files with git only for a
  trusted repository and otherwise walks the folder.

**Consequences.** Changes, Diff, Revert, and Worktrees ask for trust once per
existing project, including projects without pi resources. File search and @
mentions work before trust through the directory walk, which ignores
`.gitignore`. In trusted repositories, clean, smudge, and process filters
(including Git LFS) still run during `status`, `diff`, `restore`, and
`worktree add`/`remove`: turning them off would need every driver name and
would break LFS. git before 2.36 reads `core.fsmonitor=false` as the hook
command `false`, which only runs `/bin/false`. In a partial clone, lazy
fetches of missing objects are blocked except for `worktree add`, which must
check out blobs it lacks; there the repository's `core.sshCommand`, credential
helpers, and remote helpers can still run after trust. git before 2.44 ignores
`GIT_NO_LAZY_FETCH` and fetches as before.

pi itself starts no git in the working folder at RPC session start. In the pi
1.6.0 and 1.7.0 packages (`dist/bundle/cli.js`), `resource-loader` finds `.git`
through the filesystem; the only git call in the working folder,
`git --no-optional-locks symbolic-ref` in `FooterDataProvider`, is created only
by the interactive TUI; `package-manager` runs git inside the install folders of
`git:` packages. Commands the agent runs through its tools are covered by
approvals and trust, not by this decision.

**Alternatives.** Keep running git and only add the hardening flags (rejected:
filters and future executable settings still run before the user decides); run
git with an empty configuration (rejected: breaks LFS, `safe.directory`, and
user settings); key trust on the repository root (rejected: the trust store and
`--approve` are keyed on the workspace, and two keys would drift).

## ADR-022 — ConPTY through charmbracelet/x/conpty for Windows sign-in

**Context.** In-app sign-in runs `pi auth login` in a terminal because pi needs
one. `creack/pty` v1.1.24 has no Windows implementation (P-073), so the
Windows build hid in-app sign-in. Windows 10 1809 and later provide ConPTY.

**Decision.** Keep `creack/pty` on macOS and Linux. On Windows, use
`github.com/charmbracelet/x/conpty` (pure Go, depends only on `x/sys`, MIT)
behind an internal terminal interface in `internal/auth`. `auth.Supported()`
checks for `CreatePseudoConsole`; older Windows keeps the hidden entry points
and the terminal guide. The process lifecycle follows P-074 and P-090.

**Consequences.** One new dependency, compiled only for Windows. The ConPTY
path is covered by a `windows-latest` CI job that runs the `internal/auth`
tests; a real-machine sign-in run is still the release check. Windows output
passes through conhost, which redraws the screen with escape sequences.
brandy starts the login with its own `CreateProcess` inside a job object
(P-090); only the pseudoconsole comes from `charmbracelet/x/conpty`.

**Alternatives.** `charmbracelet/x/xpty` (adds `x/term` and `termios` and
replaces the tested Unix path for no gain); `aymanbagabas/go-pty` (pulls in
`u-root` and `x/crypto`); `UserExistsError/conpty` and the unreleased
`creack/pty/v2` (stale); a pipe-based login (pi needs a terminal); collecting
the key in brandy and writing `auth.json` (breaks the rule that brandy never
writes it); running `pi auth login` in a new console window (no output in the
app; kept as the fallback if ConPTY fails real-machine checks).

---

## ADR-023 — One atomic write layer; links followed only by the caller

**Context.** brandy had four copies of "write a temp file and rename it"
(app settings, pi configuration, `mcp.json`, the bridge extension) and a
fifth that published with a hard link (the legacy settings copy). They had
drifted: none flushed the directory after the rename, the bridge did not flush
the file, modes differed, and only pi's `settings.json` took a lock. Two saves
of `models.json` or `mcp.json` at the same moment could lose one change.

**Decision.** `internal/atomicfile` is the only place that replaces a file.
`WriteFile` writes a hidden temp file (`.<name>.tmp-*`) in the target's
directory, sets the mode exactly, flushes it, renames it over the target, and
flushes the directory (skipped on Windows, where a directory cannot be opened
for flushing). `CreateFile` publishes with a hard link and never replaces.
`WithLock` is pi's `<path>.lock` directory protocol (2 s wait for another
process, a lock older than 30 s is stale); brandy's own writers of one path
queue before they take it (P-112). Read-modify-write edits of pi's `settings.json`,
`models.json`, and `mcp.json` hold that lock. `atomicfile` never follows a
symlink; each caller chooses: pi's personal files resolve the link and replace
its target (dotfile setups), a project `.pi/mcp.json` resolves and confines
its target to the workspace before the lock and the write, and brandy's own
files replace the path itself.

App settings (`~/.brandy-agent/settings.json`) are saved only through
`settings.Store.Update`, which reads the file again under
`settings.json.lock` before each write, so a change saved by another brandy
process or by hand is kept. A file that does not parse is copied, from the
bytes read under the lock, to a new `settings.json.corrupt-<UTC time>` file;
the damaged `settings.json` stays until the replacement is written. At
startup brandy then writes defaults; during a save it first applies the
change to the last good settings in memory, and a refused change makes no
backup and leaves the file alone. If the replacement fails or brandy stops
in between, the damaged file is still at its path, so the next launch does
not seed settings again from the legacy file. Recovery is reported as soon as
the backup exists. A file that cannot be read is never replaced; the store reports
the error and refuses writes until a later save can read it. The renderer
shows a persistent notice for both cases, and Diagnostics lists the backup.

**Consequences.** Every write survives a crash or power loss as either the old
or the new file. A replaced file is a new inode: its owner, ACLs, extended
attributes, and hard links are not carried over, only the mode brandy sets. On
Windows the rename fails while another handle on the target was opened without
delete sharing (another reader, antivirus); the error is shown and nothing is
retried. A crash can leave a `.<name>.tmp-*` file or a `<name>.lock`
directory; the lock is taken over after 30 s.

**Alternatives.** Always follow links (a project link could redirect a write
outside the workspace); never follow links (breaks users who keep pi's
configuration in a dotfile repository); a retry loop for Windows sharing
violations (no evidence yet that it is needed); a single-instance lock instead
of reloading app settings (does not cover `bun run dev` beside the packaged
app). This rejected the lock only as a substitute for rereading settings
under the file lock; brandy now takes it for another reason (ADR-039), and
settings are still reread.

---

## ADR-024 — Dependabot and CI vulnerability scanning

**Context.** The repository is private on GitHub Free. Code scanning, CodeQL,
SARIF upload, and `dependency-review-action` need Advanced Security or Code
Security, so they are unavailable. Dependabot alerts and security updates do
not cover bun. Nothing proposed dependency updates or scanned for known
vulnerabilities, and `go.sum` was not tidy.

**Decision.** Dependabot (`.github/dependabot.yml`) proposes grouped updates
for Go modules and bun weekly and for GitHub Actions monthly, with a seven-day
cooldown. mygo is ignored in both ecosystems because the Go module and the
npm packages are released together. `scripts/audit.sh` runs govulncheck
(installed for the host, run for GOOS linux, darwin, and windows) and
`bun audit` on all dependencies. Unacknowledged symbol-level Go findings and
Bun advisories fail the scan. An advisory that cannot be fixed yet is
acknowledged in `scripts/audit-allow.txt` with a tracking issue. Fixture-only
acknowledgements can be limited to exact lockfiles. The scan prints matching
entries on every run and fails on stale entries. `security.yml` runs the
scan on PRs that change dependencies, on `main`, weekly, and on demand; it
blocks. The scan stays out of `scripts/check.sh` because it needs the network
and a live database. `go mod tidy -diff` runs in `scripts/check.sh` and CI,
and `go.mod` ignores `node_modules`.

**Consequences.** A new advisory turns `main`, the weekly run, and
dependency PRs red until it is fixed or acknowledged. The Go toolchain, bun,
mygo, and the govulncheck version are updated by hand. A release can be cut
from a commit whose scan is red; `scripts/release.sh` does not check it.

**Alternatives.** Renovate (needs the GitHub App installed in the
organization, with no gain at this size); GitHub-native code scanning and
dependency review (unavailable on this plan); govulncheck as a `tool` in
`go.mod` (moves shipped dependencies such as `golang.org/x/sys` and
`x/net`); scanning in the pre-commit hook (a new advisory would block every
unrelated local commit, and the scan needs the network); scanning only
production npm dependencies (dev tools also run on developer machines and in
CI).

## ADR-025 — One-off model calls in the bridge

**Context.** Generating a session title (#68), and later judging an approval
(#50), needs a single model request outside the conversation. Go never
calls a model; it resolves a provider key only to list a provider's models
(ADR-028). pi's RPC has no completion command. pi has no title
feature; its own one-off calls (compaction and branch summaries) run inside
the pi process through the model registry.

**Decision.** One-off calls run in the bridge through
`ctx.modelRegistry.streamSimple`, behind one helper, `callModelOnce` in
`internal/bridge/bridge.ts`. It uses the session's current model, so the
user's provider pays. Its rules follow pi's one-off calls: one attempt and
no retry, `cacheRetention: "none"`, a fresh `sessionId`, `reasoning:
"minimal"` with 1,536 extra output tokens for reasoning models, an own
timeout combined with the caller's signal, and a `length` stop counts as a
failure because the answer is incomplete. It returns a typed failure (`no_model`,
`timeout`, `aborted`, `error`, `length`, `empty`) instead of throwing, and
never logs prompts, replies, or error text. Each user sends only the text it
needs, capped. Generated session titles are the first user: one attempt per
new session after its first settled run, the first user and final assistant
text capped at 1,500 code points each, a rename always wins, and a failure
leaves the first message as the title. Settings → Sessions turns titles off;
it is on by default and applies to sessions started afterwards.

**Consequences.** The calls are billed by the user's provider and are not
counted in the session's usage; the user guide and data page say so. Some
reasoning models ignore `minimal` and spend the headroom thinking; their
calls fail with `length` and the feature is skipped. A pi without
`modelRegistry.streamSimple` returns `no_model`. A new user of the helper
documents what it sends in the user guide.

**Alternatives.** Calls from Go (Go would resolve every provider's
credentials, pi's sign-ins included, and speak every model API pi supports;
it resolves a key only for the model list, ADR-028); a new
RPC command (pi has none, and brandy does not patch pi); pi's
`retryAssistantCall` (a background extra must not repeat a paid request);
generating titles on `agent_end` or `turn_end` (not final: pi may still
retry, compact, or continue); backfilling resumed sessions (spends tokens on
history the user did not just write); cutting long titles (a cut title reads
worse than the first message).

---

## ADR-026 — AI-assisted approvals in the bridge

**Context.** #50 asks for a mode between Default and Full access: an AI
decides whether a flagged tool call may run, and risky, unclear, or
unchecked calls still go to the user. pi has no permission modes; the
bridge owns approvals (ADR-008, ADR-010) and is the only place that can make
a model call (ADR-025).

**Decision.** Auto (`auto`) is a third per-session mode. The order in
`tool_call` is: plan-mode block; gate off or Full access runs; a user grant
runs; `classify(name, input)` returns no risk code and the call runs; in
Auto, a floor code asks the user without a check, a cached AI allow runs,
otherwise the AI check decides; without a UI the call is blocked; otherwise
the approval dialog. `classify` is the one policy entry (#24 part 1). It
scans every rule and every path token. A path token starts after whitespace,
`;`, `|`, `&`, `(`, `<`, `>`, or a backtick, so `cat<~/x` and `echo x>>/etc/hosts`
count. Backslash and drive-letter tokens are paths only on Windows, where they
are checked with `path.win32` (`C:\…`, `\\server\…`, backslash-relative); in a
POSIX shell `\n` and `x\.env` are escapes.

The floor, which Auto never leaves to the check:

| Code | Applies to | Rule |
|---|---|---|
| `privilege` | shell | `sudo`/`doas`/`su` as a word, also after `;`, `&`, `\|`, `(`, a backtick, or `$(`; PowerShell `-Verb RunAs`, `runas`; and a command word named `sudo`, `doas`, `su`, `pkexec`, `run0`, `runas`, or `gsudo` after unquoting and path stripping (`\sudo`, `"sudo"`, `/usr/bin/sudo`, `sudo${IFS}ls`), or a program of one of these names run by `rg --pre`/`--hostname-bin` (`rg --pre=doas`) |
| `remote_script` | shell | `curl`/`wget … \| sh`, a shell running `$(curl …)`, `<(curl …)`, or a backtick download; PowerShell `iex`/`Invoke-Expression` with `iwr`/`irm`/`Invoke-WebRequest`/`Invoke-RestMethod`; and an interpreter (`sh`, `bash`, `zsh`, `dash`, `ksh`, `fish`, `python*`, `node`, `deno`, `perl`, `ruby`, `php`, `pwsh`, `powershell`) in a later pipe stage after a `curl`/`wget` command, or an interpreter, `source`, `.`, or `eval` with a `curl`/`wget` substitution |
| `system` | shell | `mkfs`, `shutdown`, `reboot`, `halt`, `poweroff`, `dd if=` |
| `fork_bomb` | shell | `:(){ … }` |
| `force_push` | shell | `git push` with `--force`, `--force-with-lease`, `-f` in a short-option group, or a `+` refspec, ending at a space, separator, `)`, backtick, quote, or the end; and the git parser's `push` with `--force`, `--force-with-lease`, `--mirror`, short `f`, or a `+` refspec after any global options (`git -C . push -f`) |
| `credential` | all | a sensitive path, glob, agent-secret or credential-directory search |
| `outside_write` | edit/write/multi_edit | path outside the workspace |
| `outside_write` | bash | a command that may change files (the raw `MUTATING_BASH` patterns, or an output redirection to a file found by the parser, including `>\|f` and `>&f`) with a path outside the workspace |
| `outside_write` | powershell | any path outside the workspace |

"Shell" is bash and PowerShell; the Default rules already apply to both. A
flagged edit is always on the floor, so the check sees only shell commands
and extension tools, never edit or file content.

**Shell words (#71).** The shell rules are a fail-safe union. Every regex rule
above runs on the raw command as before. A small parser (`analyzeShell`) then
splits the command into simple commands: separators, pipelines with newline
continuation, `(…)`, `$(…)`, `<(…)`, backticks, comments, here-docs, `\`+newline,
`$'…'`, and the PowerShell and `cmd` dialects. Quoted arguments, the word after
a shell's `-c`, `eval` arguments, `env -S` strings, here-doc bodies, and `cmd /c`
are re-read as commands up to depth 8, except text arguments: `git commit|tag`
messages, and `echo`/`printf` arguments and `grep`/`rg` patterns in the last
pipe stage without redirection. Command words are found by skipping
assignments, reserved words, and wrappers (`env`, `command`, `exec`, `nohup`,
`time`, `nice`, `timeout`, `stdbuf`, `xargs`, `sudo`, `doas`, `pkexec`, `run0`)
with their options; an unknown wrapper option, `case`, `function`, `coproc`,
or `select` makes every later word a candidate. Runners that take a command
from their arguments are read the same way from a table (`find` and `fd`
from `-exec`/`-execdir`/`-ok`/`-okdir`/`-x`/`-X`, `parallel`, `ionice`,
`chrt`, `taskset`, `flock` with its `-c` string, `setsid`, `unbuffer`,
`caffeinate`, `systemd-run`, `runuser`, `watch`, `nsenter`, `unshare`,
`chroot`, `busybox`, `fakeroot`, `strace`, `ltrace`); the quoted words of a
text command behind a runner stay code, so a runner never drops an ask. The parser only adds codes:
the `privilege`, `remote_script`, and `force_push` rows above, and Default-only
`destructive:destructive_git` for `reset --hard`, `clean -f`, remote deletes
(`--delete`, `--prune`, short `d`, `:ref`), `checkout` with `--`, `-f`, `-m`, a
long option other than the tracking and progress ones, or any argument without
`--track`, `-t`, `-b`, `-B`, `--orphan`, or `--detach` (`git checkout main`,
`git checkout src/a.ts`; only `-` and `@{-N}` are exempt), `switch` with `-f`,
`-m`, or a long option outside its table (`--discard-changes`, `--merge`,
`--conflict`), `restore` unless it is `--staged` alone, and `stash drop` and
`stash clear` (the subcommand is read exactly from the first argument, as git
does; a dropped stash leaves no reflog entry). The parser also adds a
Default-only `destructive:option_runs_program` for `rg` with `--pre`,
`--pre-glob`, or `--hostname-bin` (`--pre=x` too, every argument read, also
after `--`), with no floor of its own, like `xargs` or `sh -c`; the program
it names counts for `privilege` by name. Output redirections are read by the
parser (`>`, `>>`, `>|`, `>&file`, `&>`, `<>`); descriptor copies and closes
such as `2>&1` and `>&-` are not writes. Default stays silent for
`git stash pop`, `rebase`, `commit --amend`, `branch -D`/`-f`, and `tag -d`:
each can be recovered from the reflog or from the id git prints, and
`stash pop` keeps the stash when it cannot apply. The policy cannot
see refs or files, and `git checkout <name>` overwrites the path `name` when no
such ref exists, so an argument without a branch option asks; `git switch`
never takes paths and stays silent. git takes a unique prefix of a long option
in a subcommand (`--har` is `--hard`), so long options are matched as git
does: destructive options by prefix, allowlisted options exactly, and an
abbreviation of an allowed option counts as unknown. Deletes stay off the floor
because they name what they remove, so the check can match them to the
request. On Windows,
`$env:USERPROFILE`, `${env:USERPROFILE}`, `%USERPROFILE%`, `$USERPROFILE`,
`${USERPROFILE}`, and `$env:HOME` expand to the home directory. On Windows
the bash tool (Git Bash) finds programs as PowerShell does: case-insensitive,
with `.exe`, `.com`, `.cmd`, or `.bat` dropped, and `\` in a quoted path is a
separator. The regex rules also read the command with its top-level command
words spelled that way (`RM.EXE -rf x`, `"C:\…\rm.exe" -rf x`, also
`npm.cmd install` in PowerShell), and text arguments keep exact names: a
command whose command words fold differently has no text arguments.
`winpty` is a wrapper.

A regex hit is dropped only on the bash tool, and only when the entire
input (after trimming) is one simple command of literal words: it parses
completely; it has no `;`, `&`, `|`, newline, carriage return, redirection,
here-doc or here-string, `$`, backtick, backslash, `(`, `)`, `{`, `}`, glob
(`*?[]`), `~`, or `#` outside quotes, and no `$`, backtick, backslash, or line
break inside them; and its first word is not a `NAME=value` assignment. Then
two kinds of evidence apply: **message** (`privilege`, `recursive_removal`,
`system`, `raw_disk_write`, `recursive_permission`, `package_change`,
`package_install`) — the command word is literally `git` with the subcommand
`commit` or `tag` and the keyword lies in the `-m`/`--message` value, or the
command word is literally `echo`, `printf`, `grep`, or `rg` and the keyword
lies in its arguments (patterns and paths alike: none of them runs an
argument); **git** (`destructive_git`, `force_push`) — the command word is
literally `git` with no global options, the subcommand is `push`, `checkout`,
or `restore`, and every option is in that subcommand's table and not
destructive; a `checkout` also needs `--track`, `-t`, `-b`, `-B`, `--orphan`,
or `--detach`, because without one its arguments may be paths it overwrites
(`git checkout --quiet .`). A text command that runs text through its own
options gets no message evidence: `printf` with any argument starting with
`-v` (bash evaluates an array subscript such as `-v 'a[$(sudo ls)]'`), and
`rg` with `--pre`, `--pre-glob`, or `--hostname-bin` (rg runs the program they
name; it takes no abbreviated long options). These options are read from the
unquoted word, so `printf "-v" …` counts. `remote_script` and `fork_bomb` are
never dropped, nor are `destructive_git` and `force_push` hits inside a message
(`git commit -m "undo git push -f"` asks). Every other hit keeps main's ask,
including hits in comments and in compound commands (`git push origin main &&
ls -f`, `echo x; rm -rf /`, `echo "rm -rf x" | sh`). PowerShell is never
dropped. A floor code (`privilege`, `system`) disappears only through message
evidence, which exists only for one literal command whose command word is a
text command that runs none of its arguments; a real `sudo`, `shutdown`, or
`dd if=` is the command word or sits in a compound or wrapped command, so it
keeps its floor. A dropped hit removes the risk entirely, so
`grep -rn shutdown src` also runs in Auto without the check. The invariant is risks ⊇ main and floor ⊇ main except for
codes listed in `explain().suppressed`. The test `no regression from main`
checks it against a frozen copy of the previous policy
(`internal/bridge/testdata/policy-<sha>.ts`) over a generated corpus, next to
a table of every review input that must keep asking and the exact list of
commands that are silent now. Plan mode uses the same evidence: a pattern of
`MUTATING_BASH` blocks unless message evidence explains it (with each rule's
own kinds, so `destructive_git`, `remote_script`, and `fork_bomb` hits in text
still block); so do any parser finding, a command word that changes files
anywhere in the command (`touch`, `mkdir`, `mv`, `cp`, `rm`, `ln`, `tee`,
`truncate`, also in `$(touch f)` or as `\mv`) with an argument after it or
behind a wrapper such as `xargs` (a quoted bare name, as in
`git log -S "rm"`, is a search term), an output redirection to a
file, the mutating git subcommands, and `git branch` with `-d`/`-D`, `-f`,
`-m`/`-M`, `-c`/`-C`, or their long options and abbreviations. Plan mode also
blocks programs whose options or subcommands write files or run code given on
the command line, from a per-program table (`WRITERS`, rows of the same
`WrapperSpec` type as `WRAPPERS` and `RUNNERS`): `sed -i`/`--in-place` or a
script with `w`/`e`; `dd of=`, `tar` except list and compare, `unzip` except
list/test/print, `zip`, `cpio` except `-t`, `rsync` except list and dry runs,
`patch` except `--dry-run`; `curl` output files, `wget` except `--spider` and
`-O -`; `sort -o`, `shuf -o`, `uniq <in> <out>`, compressors except
`-c`/`-t`/`-l`, `split`, `csplit`, `mktemp`; `strace`/`ltrace`/`time -o`,
`find -delete`/`-fprint*`; `chmod`/`chown`/`chgrp`/`install`/`mkfifo`/`mknod`/
`shred`/`unlink`/`rmdir`; formatters and fixers unless they only check
(`gofmt -w`, `prettier --write`, `eslint --fix`, `black`, `ruff format`,
`rustfmt`, `cargo fmt`, `clang-format -i`, `biome … --write`, `deno fmt`,
`bun fmt`); package and toolchain changes by allowlists of read subcommands
(npm takes abbreviations; `yarn <script>`, `pnpm <script>`, and `bun <file>`
run a script, as on main, unless the name has a write row:
`yarn prettier --write .` blocks; an option before the subcommand that a row
does not list blocks, because it may take the subcommand as its value), `pip install`, `python -m venv`, `go get`, `cargo add`, `uv sync`,
`uvx`, `poetry add`; the git subcommands that write (`init`, `clone`, `config`
with a value, `worktree add`, `branch <name>`, `fetch` into a local ref, `gc`,
`--output`, `hash-object -w`, object plumbing, `filter-branch`, `lfs` other
than its listings, `rerere` other than `status`/`diff`, …; `tag -l`,
`stash list`/`show`, and `apply --check`/`--stat` alone run, as plan mode
reads the whole input as one such git command); `script <file>`; and interpreters given code with `-c`/`-e`/`-r`, `-Command`,
or on stdin (`python3 -c`, `node -e`, `perl -e`, `cat x | python3`). A write
option of a program that takes abbreviations matches by prefix, and an option
that allows matches exactly. A quoted bare name re-read from a plain command's
argument is a search term (`find . -name "node"`). A program named by path
(`python3 x.py`, `npm test`, `go build`, `make`) still runs. Default, Auto,
and the floor do not read this table. In PowerShell, plan mode reads
cmdlets by verb: approved verbs that only read or show run; every other
approved verb blocks unless the cmdlet runs with an unquoted `-WhatIf`.
`CMDLETS` lists the cmdlets whose verb misleads (`Set-Location` reads;
`Out-File`, `Invoke-Item`, and `Invoke-WebRequest -OutFile` write), and
`CMDLET_ALIASES` lists the aliases of write cmdlets; an alias counts only as
a bare name (`sc.exe` is the program), and a name that is also a program
blocks when either reading writes. PowerShell parameters match a unique
prefix, take `:value`, and a quoted word is never a parameter.
`[IO.File]`/`[IO.Directory]` members other than reads,
`[IO.Compression.ZipFile]` members other than `OpenRead`,
`IO.StreamWriter`/`FileStream`, and `ForEach-Object` with a member name that
changes files (`Delete`, `MoveTo`, …) block. `cmd` built-ins that change
files (`del`, `copy`, `move`, `ren`, `md`, `rd`, `mklink`) block. Plan mode
parses PowerShell script blocks and groups as arguments of their command,
reads the command after an assignment (`$null = New-Item d`), treats the
arguments of `Write-Host`/`Write-Output`/`echo`/`Write-*`/`throw` as text
(message evidence for one literal command with a bare command word, as for
`echo` in bash), and allows redirections to a null sink (`/dev/null`;
`$null` unquoted; `NUL` on Windows in PowerShell and `cmd`). All of this is
plan-only: Default re-reads PowerShell text and asks, and the floor reads
every output redirection. Windows programs (`reg`, `icacls`, `cipher`,
`bcdedit`, `schtasks`, `sc`, `fsutil`, `robocopy`, `xcopy`, `attrib`,
`winget`, `choco`, `scoop`, `msiexec`, `certutil`, …) use read allowlists
(`WINDOWS_WRITERS`) in every shell. The policy gives plan mode the host's
platform (`planBlocks`), so Windows names fold there too. So plan mode
blocks everything Default flags as destructive. Plan mode and the
outside-path floor read text differently on purpose. Plan mode asks whether
the workspace changes, and message evidence explains a hit inside a text
argument. The floor asks about paths outside the workspace and reads the raw
patterns. So `grep -rn rm /etc` runs in plan mode, but in Auto it still asks
the user directly.

**Command rules on parsed words (#334).** The raw rules for `rm`, `chmod`,
`chown`, `dd`, the system commands, and package commands match the program
name and the subcommand as text, so a quote or an escape hid the command:
`npm "i" -g x`, `"npm" i -g x`, `n\pm i -g x`, `npm $'i' -g x`,
`yarn 'global' add x`, `"rm" -rf build`, `'pip' install x`, a line
continuation between the words, and in PowerShell `& "npm" i -g x`,
``npm `i -g x``, and `Start-Process npm 'i -g x'`. One more regex per quoting
style would repeat P-081, so these rules now also run on the parser's words
(`commandRisks`), the way the privilege names already did: the program is a
command word of `walk` (after wrappers, in every simple command, subshell,
substitution, and re-read string), and the subcommand and options are the
unquoted values of the words after it. They add the same rule ids as the raw
rules and never remove one. The subcommand is the first word that is not an
option; while that word may be the value of the option before it
(`npm --prefix dir install`, `yarn --cwd dir global add x`), the next one
counts as well, because asking once more is the cheaper error. The word after
`--` counts when nothing before it did for certain (`npm -- i x`). The raw
global-install rule still asks for `npm test -- -g update`, where `-g` goes to
the script: dropping that harmless ask would need a third kind of evidence. `npx`, `pnpx`,
`bunx`, `npm exec`/`x`, `pnpm exec`/`dlx`, `yarn exec`/`dlx`, `bun x`, and
`corepack <tool>` pass the same check on to the command they run, also with a
version (`npx npm@latest i -g x`, `corepack pnpm@9 add -g x`), and
PowerShell's `Start-Process` (`start`, `saps`) and `cmd`'s `start` are
re-read as the command they start. In PowerShell the words after a group
(`& (gcm npm) i -g x`) are read both as a command of their own, as before, and
as arguments of the unknown command (`Analysis.grouped`), so no check on them
is lost. A program name the parser cannot read (a
variable, a substitution, an ANSI-C escape, a glob, PowerShell's `& (…)`) may
be any program: its arguments are read as npm's, pnpm's, yarn's, and bun's,
and as `rm`'s when they are `-r` and `-f`; a subcommand it cannot read
(`npm $verb x`) is a package change. The value of `case $x in` and of
PowerShell's `foreach ($x in …)` and the `[` command are not such names, and
after one the words `in`, `a`, and `r` are not read as install aliases. The same pass asks for commands that
change the machine and were silent: `link`, global and local `uninstall`
aliases (a local `npm uninstall x` asks like `npm remove x`),
`npm|pnpm|yarn config set` (after `npm config set global true` a saved
`npm install x` would install globally), `pnpm env use`, `pnpm setup`,
`bun upgrade`, `corepack enable`/`disable`/`prepare` and
`corepack install -g`, an `npm_config_global`, `npm_config_location`, or
`npm_config_prefix` setting, and the installers of other ecosystems (`pipx`,
`uv tool`, `gem`, `go install`, `deno install -g`, `volta`, `nvm`, and the
uninstall forms of `pip`, `brew`, and `cargo`). A hit of these rules counts
as a write for the `outside_write` floor, like the raw hit it mirrors. The
raw global-install rule is now a scan of each stretch between separators
from its first program name, linear in the input (64 KB took seconds as a
regex); `FORCE_PUSH` keeps its regex. What stays unread is listed in
[features](features.md#approvals-and-plan-mode) and in the paragraph below.

Static analysis does not resolve variables (`a=sudo; $a`, `${x:-sudo}`,
`x=$(curl u); sh -c "$x"`), aliases, functions, brace expansion
(`{sudo,ls}`), `git -c alias.x='!sudo ls' x`, `git -c core.sshCommand=…`,
`--exec-path`, `GIT_*` overrides, `curl u > x && bash x`,
`powershell -EncodedCommand`, ANSI-C escapes (`$'\x73udo'`), or code quoted
more than eight levels deep; main did not ask for these either. An
unresolved `$x` asks only as a program name followed by a package
subcommand or by `-r` and `-f`. Interpreters run code that static rules
cannot read; plan mode blocks inline and stdin code, not scripts by path. Plan
mode catches accidental changes, not a command written to get around it:
encoded or indirect code (`printf '\x74ouch f' | (sh)`,
`python3 /dev/stdin <<<'…'`, `bash <(echo 'touch f')`, `xargs sh -c '…' {}`),
programs run through configuration or options (`git -c core.fsmonitor=…`,
`git fetch --upload-pack=…`, `git grep -O…`, git aliases,
`rsync -e`/`--rsh`/`--rsync-path`, `~/.curlrc`, `~/.wgetrc`), transfers and
side files (`curl -T`, `curl --ssl-sessions`, `curl -w '%output{f}'`,
`wget -b`, `wget --hsts-file`), scripts and tools named by path (`make`,
`go build`, `cargo build`, `uv run`, which syncs first), `eslint --cache`,
PowerShell code plan mode does not read (instance methods such as
`(Get-Item f).Delete()`, `Add-Type` C# code, COM objects,
`Invoke-CimMethod`/`Invoke-WmiMethod`, `& $cmd`, and strings built at run
time for `Invoke-Expression`), programs not in the table
(`git pack-objects`), and output redirected by configuration
(`RIPGREP_CONFIG_PATH`) all still run.

The check goes through `callModelOnce` with the session's model, 512 output
tokens, and an 8 s timeout linked to `ctx.signal`. Its input is one JSON
object fenced as data: the tool, the command or the tool input as JSON (at
most 2 KB; a longer call asks with `too_long` and is never judged cut), the
risk codes, the workspace, the OS, and the last user message (context: cut
to 1 KB on a character boundary and marked `[truncated]`). The reply must be
exactly `{"decision":"allow"|"ask","risk":"low"|"medium"|"high","reason":"…"}`
with a reason of at most 160 characters; only `allow` at `low` runs the call.
The check never denies. A timeout, provider error, `length`, empty or
malformed reply, or no model asks with a note; nothing retries and the mode
stays. A stopped run (`ctx.signal`) returns `Cancelled.` without a dialog.

AI allows are keyed on the tool and the exact field the check saw (the
command of a shell tool, the whole input as JSON otherwise), not on the grant
key, so an allow never covers a call that differs in a field the grant key
leaves out. They are kept in a map separate from user grants, in
memory only, and cleared on every mode change and session start; calls with the
same judged field share one check in flight; a call too long to judge never
hits the cache, and a check that finishes after a mode
change is not cached. Each AI-approved call, cached or not, appends a
`brandy-agent-approval` custom entry (`toolCallId`, `tool`, `risk`, `reason`,
`model`, `cached`), which stays out of the model context and becomes a badge
on the tool card. A mode switch while a dialog is open leaves the dialog in
place: its answer decides that call, and the new mode applies from the next
call.

The approval dialog carries a structured request (#24 part 2): the select
title is `brandy-agent:approval` and one line of JSON with the tool, target,
risk and floor codes, and the check's note. The frontend translates codes
and shows the model's reason as data. The option-text match in `DialogDock`
is removed: the bridge ships with the app and is version-checked, so an
unmarked select is always an ordinary question.

**Consequences.** Flagged calls in Auto wait 0.5–3 s for the check and cost
one small request on the user's provider, not shown in session usage; the
user guide and data page list what is sent. The check is a usability layer,
not a boundary: a prompt-injected model can only approve calls off the
floor, and Default's heuristics still decide what reaches it. A user's last
message over 1 KB is judged from its first 1 KB. Reasoning models that
ignore `minimal` may fail with `length` and ask every time.

**Alternatives.** Judge every call, including silent ones (cost and latency
for no gain); let the check deny (contradicts ADR-010's no auto-deny); judge
edits with their content (sends file content; the floor covers outside and
sensitive edits instead); a separate judge model setting (deferred until
cost complaints); cut long commands before judging (a hidden tail could
carry the risk); treat the floor as advice to the model (prompt injection
could bypass it).

---

## ADR-027 — Edit models.json in place with hujson

**Context.** pi reads `//` comments and trailing commas in `models.json`
(its loader in `dist/utils/json.js`; block comments are not accepted).
brandy's writer decoded the file and wrote it back with
`json.MarshalIndent`, so adding, editing, or removing a provider dropped
every comment, sorted the keys, and reformatted the file. The only signal
was an English warning in the dialog (#40). The owner decided that brandy
must keep the comments rather than ask before discarding them.

**Decision.** `models.json` writes edit the original bytes. Under
`models.json.lock`, brandy reads the file once. brandy's pi-compatible reader
(`jsonx.StripJSONC` + `parseObject`, which mirrors pi's loader) decides
whether the file is valid and gives the old value. The existing
`saveProvider`/`RemoveProvider` code computes the new value, which is
normalised through `json.Marshal` so numbers compare by text.
`jsonx.Patch` turns the difference into RFC 6902 ops (new object keys are
appended; arrays of objects with unique `id`s are matched by id, so a
reorder is a move and a rename is a removal plus an addition), and
`jsonx.ApplyPatch` applies them one at a time with
`github.com/tailscale/hujson`. After each op it rewrites only whitespace:
the indentation in front of an inserted or moved value (copied from a
sibling), the space after a new member's colon, the closing line of the
parent, and the trailing-comma state the parent had. hujson joins a removed
or moved value's leftover comments to the next comment block and drops the
blank lines between them; brandy puts those blank lines back, so a later op
cannot take a blank-line-separated section comment for a neighbour's. A file
that uses CRLF throughout keeps CRLF, including in inserted values. It never writes,
moves, or drops comment bytes itself. hujson decides comment ownership:
the comment block directly above a value (no blank line in between) and a
comment on the same line after it travel with the value. brandy never
calls hujson's `Format`, `Standardize`, or `Minimize`. The patched bytes
must decode to the new value with the same reader, or nothing is written.
No ops means no write. A save changes only what the page changed (#131):
each field the page shows is compared with the file's value as the page
read it, an equal field keeps its raw value, and in `thinkingLevelMap` only
the levels whose value changed are written, so an unchanged save makes no
ops. The page sends the id each model was loaded with (`prevId`), so a
renamed model keeps its other fields, and a hash of the provider entry it
loaded; the save is refused when that entry changed since. A missing, empty, or whitespace-only file starts as
`{}`. `settings.json` keeps the plain-JSON writer: pi writes it as plain
JSON.

**Consequences.** Comments, trailing commas, key order, indentation, and
untouched number text survive add, edit, and remove. Removing a provider or
model removes its own comments; a section comment directly above the first
provider is removed with it unless a blank line separates them. Renaming a
model keeps its fields but drops the comments attached to the old id,
because the patch matches models by id; until #131 a rename dropped the
model's unknown fields too. Values brandy cannot show (`"reasoning": false`,
`128000.5`, `"16k"`, a numeric thinking level) stay until the user edits that
field. A file the reader rejects, or an edit hujson cannot apply, is left
alone and the raw error is shown (`parse models.json: …`, `edit models.json:
…; edit it by hand`). An empty `models.json` is no longer a read error. The
app links one more Go module (BSD-3-Clause, listed in
`reviewedGoModules`). When pi changes its loader, re-check
`jsonx.StripJSONC` against it.

**Alternatives.** Ask before writing plain JSON (rejected by the owner: it
still loses the comments); write plain JSON and keep a backup (a second copy
of the configuration); format the whole file with `hujson.Format`
(rewrites the user's layout with tabs and aligned values); a hand-written
JSONC editor (more code than the patch layer on top of hujson); match
renamed models by position (a comment about the old id would stay on a
different model).

---

## ADR-028 — List provider models from Go

**Context.** Adding a custom provider means typing each model ID by hand,
which is slow and error-prone (#8). Most providers publish a model list:
OpenAI-compatible endpoints at `GET <baseUrl>/models`, Anthropic at
`GET <baseUrl>/v1/models` (the Anthropic SDK adds `/v1`, so pi's Anthropic
base URLs end without it). The provider form's draft (API type, base URL,
key) is not saved yet, so pi cannot list it, and `pi --list-models` lists only
configured models.

**Decision.** `PiConfig.ListModels` in `internal/piconf` sends the one listing
request from Go when the user presses "Fetch models". It supports
`openai-completions` and `openai-responses` (OpenAI shape, `Authorization:
Bearer`, a `data` array or a top-level array) and `anthropic-messages`
(`x-api-key`, `anthropic-version: 2023-06-01`, pages of 1,000 through
`after_id`); every other API type gets `unsupported_api` without a request.
The key follows pi's rules: a typed key is trimmed; `$NAME` and `${NAME}`
read brandy's environment, which pi sessions inherit, and an empty variable
counts as unset; a `!command` key or header is refused (`command_value`):
running a command from a form fetch is surprising and slow, and the user can
type the key once. An empty draft key on an existing provider uses the stored
key only when the draft base URL has the stored URL's origin; the stored
`headers` and `authHeader` follow the same origin rule whatever the key's
source. One origin function (lowercased scheme and hostname, default ports
443 and 80, nothing else normalised) serves this rule and the redirect check:
at most 3 redirects, all within the first origin. A base URL with user info
is refused, because Go would send it as Basic auth. The proxy matches pi's:
`http_proxy`/`HTTP_PROXY`, `https_proxy`/`HTTPS_PROXY` (falling back to the
http proxy), `no_proxy`/`NO_PROXY`, and pi's `httpProxy` setting for unset
upper-case variables; TLS trusts the system roots plus `NODE_EXTRA_CA_CERTS`.
Limits: 20 s per call, 10 s dial and TLS handshake, 15 s to response headers,
16 MiB read in total, 10 pages, 5,000 IDs (`truncated`), IDs of at most 200
characters without control characters. Answers are problem codes the page
translates; a provider's own error message is redacted (the key, header
values, and their URL-escaped forms, Bearer tokens, `sk-` keys) and cut to 300
characters. Raw Go errors, which name the URL, are never returned, and
nothing on this path is logged. An ID or name that contains the resolved key
or a resolved header value, or a space-separated part of one such as the
token after `Bearer`, of at least 16 bytes is dropped (shorter values such
as `anthropic` in a gateway header would hide real IDs), so an echoing provider cannot hand a stored key to
the page. The page cancels the call through mygo's abort signal when the
draft changes or the form closes. Picked IDs only change the draft; saving
stays `SaveProvider` and the default model is not touched.

**Consequences.** Go now resolves a provider key in memory for this one
request; it does not store, log, or return it. The page is already inside the
trust boundary: it answers approvals through `respondUI` and can save a new
base URL or a `!command` key with `SaveProvider`, which pi then sends or runs.
The same-origin, no-command, and redaction rules therefore guard against user
mistakes and accidental leaks (a changed host, a provider that echoes the
key), not against a compromised page. A provider that echoes a transformed
key (for example base64) inside its error message is not caught. Go never
proxies localhost or loopback addresses, while pi's undici proxies them unless
`NO_PROXY` lists them: with a proxy set, a fetch from a local server can work
and a chat with the same provider then fail through the proxy. Adding
`localhost` (and `127.0.0.1`) to `NO_PROXY` makes both direct. Gateways
with another list format (Ollama's `/api/tags`) show `not_found` or
`bad_response`; the user adds models by hand, as before.

**Amendment (#130): declared parameters.** A listed model also carries the
context window, output limit, and reasoning flag its item declares
(`internal/piconf/listparams.go`), so a model added from the list is prefilled.
Known names are read in a fixed precedence (context: `context_length`,
`context_window`, `max_context_length`, `max_model_len`, `max_input_tokens`,
`top_provider.context_length`; output: `max_output_tokens`,
`max_completion_tokens`, `top_provider.max_completion_tokens`, `max_tokens`);
the first name present and not `null` is the declaration, and `null` means not
declared. Reasoning is set only by an explicit declaration: `reasoning`,
`capabilities.reasoning`/`thinking` (`true` or `{"supported": true}`), a
capabilities list naming `reasoning` or `thinking`, or `supported_parameters`
with `reasoning`, `reasoning_effort`, or `include_reasoning`. An invalid value
(not a number, not positive, not a whole number, above 100,000,000, a
non-boolean flag, an unexpected nesting) is never replaced by another name or a
default: the field stays empty and the model carries an issue (field, key
path, code); an output limit above the declared context window is not
prefilled either. A value that cannot be read drops only that parameter, never
the model. The credential boundary is unchanged: the parameters are integers
and a flag, an issue's key path comes from brandy's own table, and its value is
only the JSON number text of at most 32 characters (a longer text is dropped,
not cut, so a cut copy of an echoed key cannot slip past the check) and is
dropped when it contains a resolved secret, so no provider string reaches the page through them.

**Amendment (#175): input modalities.** A listed model also carries the input
modalities its item declares, so a model added from the list can keep image
input. `modalities.input` and OpenRouter's
`architecture.input_modalities` are read in that order; a list is the final
declaration, and only `text` and `image` from it are kept. When neither path
holds a list, `supports_vision: true` adds `image`. A value of another shape is
ignored. A text-only declaration writes nothing, because pi already defaults
to `text`; only a declared `image` writes `input`. The model editor exposes the
same field, the composer warns when an attached image meets a model without
`image`, and no part of this path infers capability from a model name. `input`
is written only from brandy's own two values, so provider strings still never
reach the page through it.

**Alternatives.** A `fetch` in the webview (CORS, the key in the devtools
network log, and the stored key would have to reach the page); the bridge
(needs a running session, and the dialog works without one);
`pi --list-models` (lists configured models only); mygo's OS proxy lookup
(pi does not use the OS proxy, so a list could work where chat fails); running
`!command` keys like pi (a command started by a form fetch).

## ADR-029 — Companions as pi agent files

**Context.** brandy kept companions (UUID, name, role prompt, avatar) in its
own `settings.json`, where only brandy could use them (#9). The pi ecosystem
has a convention for agent definitions: one Markdown file per agent, YAML
frontmatter with `name`, `description`, `model`, and `tools`, and the system
prompt as the body. Core pi 1.7.0 does not read these files (nothing in
`dist/` loads an `agents` directory, and its trust resources have no
`agents` entry). The reader is pi's example `subagent` extension
(`examples/extensions/subagent/agents.ts`): it reads flat `*.md` files from
`getAgentDir()/agents` and from the nearest `.pi/agents`, skips a file unless
`name` and `description` are strings, and lets project agents replace user
agents by name.

**Decision.** `internal/companions` stores each companion as such a file.
The user's files are in `<PI_CODING_AGENT_DIR>/agents`
(`~/.brandy-agent/agent/agents`), which pi's extensions also read when brandy
launches pi. Project files are in the nearest `.pi/agents` (changed from
`.brandy-agent/agents` in #270 so project companions share the directory with
pi's ecosystem and subagent extensions), and load only in a trusted project; the
directory is a trust resource. brandy does not read terminal pi's `~/.pi/agent/agents` or
`~/.agents/agents`, in line with not importing terminal pi configuration.
brandy applies `name`, `description`, and the body; it keeps `model`,
`tools`, and other keys but does not apply them (the per-companion choice
of hidden pi prompt sections is kept in the index, see ADR-033). It always writes
`description`, empty if needed, so pi's extension does not skip the file.
The UUID and the avatar stay in brandy's index `companions.json`, because a
file name and `name` can change. The frontmatter is parsed with
`go.yaml.in/yaml/v3` (MIT and Apache-2.0); the split follows pi's
`extractFrontmatter` byte for byte, and the bridge, which only splits, shares
a test corpus with Go. Edits replace only the lines of the `name` and
`description` values and the body, checked by reading the result back
(other keys and comment lines unchanged), as `models.json` edits do
(ADR-027). A damaged index blocks writes until the user resets it, because
avatars exist only there. The settings list is migrated once at startup and
kept unchanged; `companionsMigrated` records that it is done.

**Consequences.** Companions are visible to pi's agent extensions in both the
user directory and `.pi/agents`, and hand-written files appear in brandy when
the window regains focus. A project that is already trusted and has
`.pi/agents` asks for one review. pi's
example trims the body, so migrated prompts lose leading and trailing
whitespace. Exotic YAML (a flow mapping, indented top-level keys, an
anchored `name`) is refused with "edit it by hand". Rename and delete touch
two files and the index without a transaction; a crash leaves an orphan
file that shows as a duplicate or an unindexed companion, never a loss. A
companion created by an older brandy after the migration is not migrated
again. The app links one more Go module (listed in `reviewedGoModules`).

**Alternatives.** Keep companions in `settings.json` and export files (two
sources of truth); `.brandy-agent/agents` for project files (initially chosen
as a brandy-specific directory, later replaced by `.pi/agents` in #270 for
compatibility with pi's ecosystem); re-encode the whole
frontmatter (reflows the layout and drops comments); a bridge fallback to
`settings.json` while migration is incomplete (two sources of truth).

## ADR-030 — The bridge handshake fails closed

**Context.** Every brandy session runs the bundled bridge in pi, which holds
approvals, plan mode, companions, and titles. On pi 1.6.0 and 1.6.1 a bridge
whose `session_start` throws only produces `extension_error`; pi still
answers `get_state`, so the session reported ready with approvals half set
up. When `bridge.Ensure` failed at app start, `main.go` only logged it and
every session ran without the bridge. In both cases the window showed
nothing (#21).

**Decision.** At the top of `session_start` the bridge checks that pi
provides every API it calls; its last statement sets the status
`brandy-agent:bridge` to `{"missing":[]}`, or to the missing list when one is
absent. `Manager.Start` writes the bridge on every start and requires that
frame, with an empty list, before the `get_state` answer. Otherwise it
closes pi and returns an error with pi's version, the bridge version, the
cause (the Ensure error, the bridge's first `extension_error`, or the missing APIs),
and how to recover. Nothing falls back, retries, or starts another pi. Go
consumes the frame and never forwards it. There is no protocol version:
Go and the bridge ship in one binary, and pi's version comes from the
probe. pi's event names cannot be checked at runtime, so CI runs the real pi
tests against the pinned floor (`piinfo.Min`) and the latest tested pi, and
proves there that each of the bridge's `pi.on` events fires.

**Consequences.** A pi that lacks an API or breaks the bridge's startup
refuses every session with a message instead of running without approvals.
Only titles and the Auto check (without `streamSimple`) and tree navigation
(without `navigateTree`) degrade. A full disk or wrong permissions on the
data directory refuse sessions until they are fixed, and the next start
works without restarting the app. A renamed event in a pi version CI has
not tested goes unnoticed until its Dependabot PR runs (P-015).

**Alternatives.** Run without the bridge and show a warning (approvals
silently off, which is worse than no session); a protocol or bridge version
exchange (nothing independent to compare); partial degradation per API
(partial approvals are worse than none); typechecking the bridge against
pi's `.d.ts` (the bridge reads events as `any`, so it catches almost
nothing).

---

## ADR-031 — Read session history tail-first in pages

**Context.** Opening a session read the JSONL from the start, up to 128 MB,
and sent the whole active branch to the page. On a 2 vCPU development host a
200 MB session took 1.55 s to read and 0.78 s to encode, peaked at 945 MB of
Go memory, sent 129 MB of JSON (267 ms to parse in JSC), and still showed only
the beginning of the history with a note, never the latest messages (#22).

**Decision.** `Sessions.Read` and `ReadAt` return only the newest page of the
active branch, and `Sessions.ReadEarlier` returns the page before a cursor.

- A page holds at most 1,000 entries or 2 MiB of lines, and always at least
  one entry, so an oversized leaf line is still shown.
- Go reads the file backward from the end in 64 KB blocks, follows
  `parentId` from the leaf, and decodes only the lines that hold the wanted
  id (or a JSON escape). A final line without a newline, or one that does not
  decode, is being written and is skipped.
- A page does not start with a tool result or approval whose call is on an
  earlier page: when a page is full it grows back to the calls of its
  results, up to twice the limits. A user message ends that search.
- The cursor is `{before, offset, header}`: the id of the oldest loaded entry,
  the offset of its line, and the header id. `ReadEarlier` checks that the
  header is the same, that the offset is inside the file and at a line start,
  and that the line there has the id. Otherwise it returns `session history
  changed`; the page reads the newest page again and says so. Appends keep
  cursors valid; a rewrite invalidates them.
- The first page also carries what the page cannot rebuild from loaded
  entries. The context breakdown folds the system lines back to the nearest
  compaction with a prompt snapshot, which replaces everything before it, as
  in pi. `todoSnapshot` is the newest entry before the page that sets the todo
  list, as a raw entry; only lines that hold `"tasks"` or `"todos"` (or an
  escape) are decoded. The page folds it before its own entries.
- The page prepends an earlier page when the reader reaches the top, after
  the first scroll to the latest message, or on Load earlier. It applies a
  page only if the path and cursor still match. A re-read after a tree move
  splices: when the new page's oldest entry is already loaded, the
  loaded entries before it stay, with the oldest cursor.
- There is no index file. Name and first message come from the cached
  summary scan.

**Consequences.** On the same host the first page of a 200 MB session with a
compaction and a todo set in its last 4 MB reads in about 100 ms, peaks at
18 MB, and sends 2 MB (4 ms to parse, 1.4 ms to fold). The cost is the page
plus the bytes since the latest compaction and todo set. A session that never
set a todo list walks to its root to prove that, about 4.3 ms per MB here
(860 ms at 200 MB), with constant memory. Find in chat and the Agents tab
cover loaded entries only and say so, with a Load earlier action. Leaf moves
to an entry not yet written are reported as not found instead of not loaded.

**Alternatives.** Keep the 128 MB front read (shows the wrong end of the
history); an index sidecar of entry offsets (a second file to keep in step
with pi's writes, for little gain over a backward read); send the whole
branch and virtualize only the DOM (the cost is in reading, encoding, and
parsing, not rendering); compute todos in Go (duplicates `extractTodos`).

## ADR-032 — Find how to turn thinking off on an OpenAI-compatible endpoint

**Context.** Choosing **off** in the model picker did not stop thinking on
custom OpenAI-compatible providers (#284). Chat Completions has no common
off switch: endpoints obey `reasoning_effort: "none"`, `enable_thinking:
false`, `thinking: {type: "disabled"}`, or `chat_template_kwargs.
enable_thinking: false`. pi sends one of them according to the model's
`compat.thinkingFormat`, and guesses the format only for a few hosts
(DeepSeek, Z.ai, Together, OpenRouter, Ant Ling). For any other endpoint the
format is `"openai"`, and for **off** pi sends nothing unless
`thinkingLevelMap.off` names a `reasoning_effort` value, yet it still offers
**off**. A model that thinks by default (Qwen3 and others, on hosted APIs,
gateways, or vLLM) kept thinking. pi's own catalog avoids this by giving
each model either a real off value or `off: null`; providers made in brandy
had neither.

**Decision.** When the user chooses **off** for an `openai-completions`
reasoning model in `models.json` that has no `thinkingLevelMap.off` and no
model or provider `compat.thinkingFormat`, on an endpoint pi does not
recognise, the store first calls `PiConfig.PrepareThinkingOff`. Go sends
short streamed chat completions to the model's endpoint with the key, stored
headers, proxy, TLS, and redirect rules of ADR-028, and stops reading each at
the first thinking or answer text. It tries the four fields in the order
above, each with its off value and, if that answered without thinking, its on
value. The first field whose off answers without thinking while its on
thinks is written to the model entry: `compat.thinkingFormat` (`openai`,
`qwen`, `deepseek`, or `qwen-chat-template`), plus `supportsReasoningEffort:
true` and `thinkingLevelMap.off: "none"` for `openai`. If the model thought
and no off request was answered without thinking, Go writes
`thinkingLevelMap.off: null`, which pi reads as "cannot turn off" and stops
offering. The store reloads pi's models in every open session after a write and then sets **off**,
or warns and keeps the level. A model that never thought gets no write and
**off** is set as before. A failed check (key, model name, rate limit,
network, or every body refused) writes nothing, keeps the level, and shows
the reason. The write holds `models.json.lock`, edits in place (ADR-027), and
is skipped if the entry changed during the check. Thinking text is either a
`reasoning_content`, `reasoning`, or `reasoning_text` delta, `reasoning_details`,
or answer text that opens with `<think>`.

**Consequences.** **off** works on any endpoint that has one of pi's off
switches, and disappears on one that has none, after one check per model of
at most eight requests that stop at the first token. The result is ordinary
`models.json` configuration the user can see and edit; to check again, remove
the model's `thinkingLevelMap.off` and `compat.thinkingFormat`. The pair test
means a field the endpoint ignores cannot pass because the model skipped
thinking once. A model that decides per prompt whether to think and ignores
every field can still leave **off** unchanged; that is the behavior before
this change. The list of hosts pi recognises is copied from pi-ai's
`detectCompat` (same in pi 1.6 and 1.7) and must follow it. Model-level
`headers` are not sent, and a `!command` key is refused as in ADR-028; the
check then reports a problem and writes nothing.

**Alternatives.** Send `reasoning_effort: "none"` by default (many endpoints
reject unknown values, turning extra thinking into failed requests); a table
of hosts and their formats in brandy (a second copy of pi's knowledge that
misses gateways and self-hosted servers); a format selector in the provider
form (every user would have to know their endpoint's switch); hide thinking
blocks in the transcript (the model still thinks and is billed for it).

## ADR-033 — A companion can leave pi's prompt sections out

**Context.** A companion's role prompt was only appended after pi's system
prompt. The model was first told it is a coding assistant running inside pi,
then given pi's tool notes, rules, and documentation paths, `APPEND_SYSTEM.md`,
the `AGENTS.md` files, and the skill list. For a companion that is not a
coding role (a translator, a writing partner) these contradict or dilute the
role prompt (#287). pi 1.6 and 1.7 build the prompt from named sections, and a
`context_with_system` handler's result is the request as sent, so sections can
be removed without a pi change. ADR-029 applied nothing but the name,
description, and body of a companion file.

**Decision.** A companion's index entry holds `hide`, a list of pi section
names: `preamble`, `tools`, `rules`, `docs`, `addendum`, `project_context`,
and `skills`. The editor shows them as two groups, pi's built-in prompt and
the user's and project's content, each with one checkbox per section. The
default hides nothing. The bridge reads the list with the role prompt at
`before_agent_start` and, in `context_with_system`, removes those sections
from every system message of the request; a hidden `preamble` is replaced by
the role prompt. Nothing pi persists changes, so the setting applies from the
next run and can be undone. The working directory, the plan section, and
sections other extensions add cannot be hidden. The list lives in the index,
not the file's frontmatter: the bridge already reads the index on every run
and does not parse YAML, and the index belongs to the user, so a project's
file cannot switch off the user's own `AGENTS.md` or `APPEND_SYSTEM.md`.

**Consequences.** Tools stay declared to the provider and approvals and plan
mode are unchanged, but a companion without `rules` or `skills` gets no usage
guidance and does not know which skills exist unless its own prompt says so;
`/skill:name` still works. Hiding `preamble` also hides a personal or project
`SYSTEM.md`, which is that section. A project companion's setting is not
shared through version control; each user sets it. The session file still
records every section, so the context panel subtracts the hidden ones from
its estimate. An extension that replaces the whole system prompt still wins.
The section names are pi's: a pi release that renames one leaves that
checkbox without effect until brandy follows, which the real pi test reports.

**Alternatives.** One switch that drops everything (the owner wanted to keep,
for example, `AGENTS.md` while dropping pi's introduction); a frontmatter key
(travels with the file, but needs YAML parsing in the bridge, a wider `Edit`,
and lets a project file hide the user's content); changing
`before_agent_start` sections (pi would persist the result, and turning the
setting off could not restore old sessions); a custom `SYSTEM.md` per
companion (pi reads one per profile and project, not per chat).

---

## ADR-034 — Speech requests from Go

**Context.** Reading a reply aloud needs a text-to-speech service (#286).
pi has no speech API and its RPC has no command for one, so pi cannot make
the request. The page must not hold a key, and brandy keeps no credential
store of its own. Speech services differ in where they run: an existing
provider that also serves `/audio/speech` (OpenAI and gateways), or a
separate service, often on the same machine, that is not an LLM provider and
cannot be a `models.json` entry, because a provider there needs a model.

**Decision.** `PiConfig.Speak` in `internal/piconf/speech.go` sends `POST
<base>/audio/speech` with `model`, `voice`, `input`, `response_format:
"pcm"`, and `speed` when it is not 1, and streams the audio to the page
through a mygo channel; the page plays it with Web Audio. The connection is
one of two kinds. A provider from `models.json` is planned exactly as a
model-list request (ADR-028): its stored base URL, key, `headers`, and
`authHeader`, sent only to the stored origin; an `anthropic-messages`
provider is refused. A separate address carries no key in brandy: the
setting names an environment variable, read at request time by pi's
`${NAME}` rule, and a literal key, a `$` reference, or a `!command` is not
a name and is refused. Without a variable the address must be `localhost`
or a loopback IP. Proxy, TLS, redirects, error redaction, and "nothing is
logged" are ADR-028's. PCM is 16-bit little-endian mono at 24 kHz unless
the `Content-Type` declares a rate of 8 to 48 kHz; chunks hold whole
samples. A service that answers with MP3 or WAV instead, by type or by a
`RIFF` or `ID3` header under a generic type, is read whole and decoded by
the page. Limits: 4,096 characters of text, 30 s to response headers, 15 s
for each read (the timer stops while the page takes a chunk), ten minutes
of PCM, 8 MiB of encoded audio. Closing the channel, aborting the call, or
closing the window cancels the request. `PiConfig.SpeechVoices` asks `GET
<base>/audio/voices`, which is not part of the OpenAI API: any failure
leaves the voice a typed ID. The non-secret choices (service, model, voice,
speed) are `speech` in brandy's `settings.json`; they need no schema
version, because a file without them loads as off.

**Consequences.** Go now sends reply text, chosen by the user, to the
speech service they configured; this is a second request kind beside the
model list and the thinking-off check (ADR-032), and still not a model call
in a conversation (ADR-025). A provider's key is resolved in memory for the
request and never stored, logged, or returned. A remote service with its
own key needs an environment variable set before brandy starts, which is
more work than typing a key; in exchange there is no second place where
keys live. A service on the local network without a key is refused; set
any variable to use it. The page schedules PCM as it arrives, so a stopped
playback has already received at most what the service produced. Speech is
billed by the service and is not shown in a session's usage; the user guide
says what is sent.

**Alternatives.** Play the audio in Go with mygo's `audio` package (no
autoplay policy to satisfy, but playback state, pause, and the per-message
cache would live across IPC, and MP3 needs another dependency); fetch from
the page (the page would hold the key and meet CORS); a custom protocol
serving the audio to an `<audio>` element (WebView2 gives the page nothing
of a custom-scheme response until it is complete, so nothing would play
while the service still synthesizes); store a speech key in the system
keychain through `mygo.Secrets` (a second credential store, with its own
unlock prompts and failure modes, for one optional key); write a speech
provider into `models.json` (pi requires a model there and would offer it
in the model picker).

---

## ADR-035 — Context overflow and compaction outcomes in the chat

**Context.** After a context overflow the chat looked stuck (#302). pi
recovers from an overflow it recognises by itself: it removes the failed
reply from the model context with a `context_edit` entry, compacts with
`compaction_start.reason` "overflow", and retries once; a second overflow
ends with `compaction_end.errorMessage`. The page cleared its error banner
only when a new run started, so a successful compaction left the old error
in place, a manual compaction never refreshed the context size (pi sends no
`agent_settled` after it), and the banner's only button closed the session.
pi decides what counts as an overflow with provider-specific patterns in
`pi-ai`; a gateway that rewrites the provider's message is not recognised.

**Decision.** The page tracks where a banner error came from (`errorSource`:
a failed reply, an overflow pi could not recover from, or a failed
compaction). It learns that an error is an overflow only from pi's
structured fields, `compaction_start.reason` and `compaction_end.reason`;
it does not copy pi's patterns. A successful compaction clears an error
from those sources and marks the context size unknown until pi reports one.
For those errors the banner offers Compact context, unless pi said there is
nothing to compact, and Dismiss; errors from starting pi, the bridge, or an
extension keep Close. pi's compaction messages are mapped to copy that says
what to do next, and unknown messages are shown as is. `sessions.Read`
passes `context_edit` entries with their target and raw replacement; the
page marks each target with the latest edit on the loaded branch, and folds
a failed reply pi removed. During a run the edit targets an entry the page
holds under a live id, so the page reads the newest page again once pi
settles; it drops that read if the history changed meanwhile and tries
after the next run. A manual compaction that pi refuses (`pi compact: …`)
is reported by pi's `compaction_end`, so it shows no toast; a compaction
that passes the deadline of Go's `Manager.Compact` shows a toast that pi may still
finish.

**Consequences.** An overflow pi recognises reads as a short compaction row
with its reason and, if the retry also fails, one actionable banner. An
overflow pi does not recognise still looks like any failed reply, so the
banner offers Compact context for every failed reply, which costs a model
call for errors that compaction cannot fix. The marks are generic, so a
later message deletion through `context_edit` (#300) shows the same way. A
failed reply rejected before it streamed has no content and still has no
transcript row. The banner has no "compact and retry": pi already retries
once after its own overflow compaction, and its RPC has no command that
continues a turn; a client retry would send the prompt again and put a
second copy of the user message in the context. After compacting, the user
sends the next message.

**Alternatives.** Copy pi's overflow patterns into the page (two lists that
drift, and the page would still miss what pi misses); resend the last
prompt after a compaction (duplicates the user message); keep the error
until the next run (the bug); keep live ids and resolve the edit's target
through `get_entries` (reads every entry of the session for each edit).

## ADR-036 — Pace streamed text on the display side

**Context.** Some providers send a reply in chunks every few hundred
milliseconds, and a chunk appeared all at once (#301). Before #301 every
delta batch from the Go coalescer (one per 16 ms at most) also rendered the
whole App, and the Markdown block took its text through `useDeferredValue`:
once a render neared a frame, each new delta restarted the deferred render,
and the text stood still and then jumped.

**Decision.** The App reads sessions as shells without the streaming
message (`store/session-shell.ts`); only `ActiveTranscript` and the
transcript below it read `live`, and the changes panel reads only its tool
calls. While a text block is the streaming tail of a reply, `Markdown`
shows a prefix of it that a frame loop advances (`lib/stream-reveal.ts`):
the pace is 1.2 times the arrival rate measured over about 400 ms, or the
backlog spread over 250 ms, whichever is faster, so a burst drains with a
250 ms time constant; there is no hard cap on the lag. That render is synchronous
once per frame, not deferred. The block shows its whole text as soon as it
is no longer the streaming tail, and at once with `prefers-reduced-motion`.
The store, find in chat, Copy, and read-aloud use the text that arrived,
not the shown prefix. Following the latest output glides once per frame
(`lib/transcript-viewport.ts`).

**Consequences.** For a bursty provider the shown text trails the arrived
text by a few hundred milliseconds: in a 60 fps simulation of `stepReveal`,
the oldest unshown character waited at most 0.33 s with 150 or 1,200
characters every 300 ms, and 0.53–0.55 s with 2,000–5,000 characters at
once. A steady stream trails by a frame or two once the rate is known. A long reply
re-renders Markdown at most once per frame, and the render is not
interrupted, so a slow render lowers the frame rate instead of stopping the
text. The App shell no longer renders per delta, so values it computes at
render time, such as the sidebar's relative ages, refresh on the next other
change rather than during a stream. Streamdown 2.8 already parses settled
blocks incrementally (0.6 ms per append at 40k characters against 10 ms
for a fresh parse, `testing.md`), so the app adds no block cache. Rendering
every frame made the cost of each DOM update visible: the code block toolbar
CSS now follows Streamdown's element order instead of `:has()` (P-109).

**Alternatives.** Streamdown's `animated` option (fades in each word with a
staggered delay capped by `maxBacklogMs`; it wraps every word in a span,
still renders once per delta, and adds a fade the design system reserves
for the cursor); coalescing deltas into the store per animation frame
(keeps chunk boundaries, so a bursty provider still jumps); keeping
`useDeferredValue` with the reveal (the reveal's own update would restart
it every frame).

## ADR-037 — Delete messages through the bridge, then through pi's context_edit

**Context.** Users want to delete a user message or a reply so that the
model no longer sees it (#300). pi expresses this with a `context_edit`
entry (`replacement: null`) that its projection, compaction, and branch
summaries honor, but pi 1.6 to 1.8 offer no way to append one on demand:
the extension context's `sessionManager` is read-only, and RPC has no such
command. Extensions can return `context_edit` drafts only from the
`turn_end` and `agent_before_settle` boundaries. brandy never writes the
session file (ADR-005). A tool result without its call, or a call without
its result, fails the next provider request; pi removes a failed reply
together with all of its tool results for that reason.

**Decision.** The bridge command `/brandy-agent-delete delete <entryId>`
(Go: `Agent.DeleteMessages`) records a deletion as a bridge custom entry
`brandy-agent-delete` `{ ids }` with `pi.appendEntry`, only while pi is idle.
The bridge computes the span from the branch: a user message takes its
whole turn (every model-visible entry up to the next user message, `!`
command, or branch summary), and an assistant message takes the tool
results of its calls that follow it before the next user or assistant
message. Each reply a user message's turn takes brings its results found
the same way, so a result past a `!` command between two of a reply's
results goes with its call. Providers reuse call ids
across turns (`call_0` from local OpenAI-compatible servers; Gemini ids are
unique per message only), so a result elsewhere with the same id belongs to
another call and stays. A user message cannot be deleted without its replies:
replies that answer nothing confuse the model, and the turn would no longer
start with a user message. Only entries in pi's current projection can be
deleted; a message a compaction summarized cannot be, and the page disables
Delete with an explanation.

Until pi holds its own edit, the bridge applies a pending deletion itself:
`context` removes the deleted messages from each request,
`session_before_compact` removes them from the messages pi summarizes, and
`session_before_tree` removes the entries from a branch summary (the last
two change the arrays of the event's preparation in place; pi reads them
after the handlers). At the next `turn_end`, or `agent_before_settle` for a
run without a turn, the bridge returns one `context_edit` draft per pending
entry; from then on pi's own projection leaves them out.

The request's messages are clones of pi's agent state, which pi rebuilds
from the session projection, and carry no entry id. The bridge matches them
to entries through `ctx.sessionManager.buildSessionProjection()`: a message
is identified by role, timestamp, and call id (pi stamps user, assistant,
and tool result messages once and saves that object), or for a custom
message, whose projection gets a new timestamp, by type, content, and
details. The n-th request message with a key is the n-th projected message
with that key. When another extension changed the count of a key that a
deleted and a kept entry share, the bridge drops every message with the key
and notifies once: a deleted message is never sent. It then drops a tool
result whose call went with a deleted message.

Undo is `/brandy-agent-delete restore <entryId>…` (`Agent.RestoreMessages`),
a `{ restore }` record that cancels whole deletion records. It is allowed
only while the deletion is pending: no native edit of its entries, no
compaction after it, and its entries still in the projection. After pi
applies the deletion, restoring would need a `context_edit` with the
original content, which would mark the row "Edited in context" and could
only be written at the next boundary; the page instead says the deletion is
permanent once the next message is sent. Records and pi's edits are
branch-local and sit at the leaf of the moment of deletion, as for pi's own
edits: tree navigation to, or a fork from, any entry older than the record
shows and sends the messages again, even an entry after the deleted
messages (delete turn 2, then fork from turn 4: turn 2 is back). The page
does not warn about this; the user guide says so.
`sessions.Read` passes the records like other custom entries; the page folds
the rows of each record into one "N messages deleted" row that opens to the
rows and offers Undo while it is pending. Adjacent deletions stay separate
rows, and Undo sends one entry id of its record, so a long turn stays within
Go's 512-id limit. The judge, title, and plan
approval read the branch without removed entries.

**Consequences.** Deleted messages stay in the session file, so deletion
frees no disk space, and usage statistics keep their tokens. The next
request no longer matches the cached prompt prefix. Between the deletion
and the next turn end, pi's own reads of the branch, such as `export_html`
or another extension's model call, still see the messages; the compaction
and tree-summary filters depend on pi reading the preparation arrays after
`session_before_*`, which `TestDeleteMessagesRealPi` checks against the
pinned pi versions together with the request filter, pairing, the native
edits, undo, and branch scope. File operations that a deleted message read
or wrote can still appear in a compaction's file list. The bridge requires
`ctx.sessionManager.buildSessionProjection` and `ctx.isIdle` (ADR-030).

**Alternatives.** Rewrite the JSONL (ADR-005); delete only up to the
branch point with tree navigation (cannot remove one message in the
middle); keep the deletion bridge-only (pi's compaction and summaries would
not honor it, and every other reader would need the bridge's rules); allow
deleting a user message alone (consecutive replies with no question); wait
for an upstream on-demand `context_edit` API (not offered by pi 1.8).

## ADR-038 — Compact at a share of the context window, after a run settles

**Superseded by [ADR-046](#adr-046--the-compaction-threshold-is-pis-per-model-reservetokens)** (#331).

**Context.** pi compacts by itself when the context exceeds
`contextWindow - reserveTokens` (`compaction.reserveTokens`, 16,384 by
default): on a 128k model at 87.5%, on a 1M model at 98.4%. Users want to
compact earlier, at a share of the model's window (#303). pi's settings hold
only an absolute reserve, global or per `provider/model` in
`compaction.modelOverrides`; an extension can read the settings
(`pi.getSettings()` returns a copy) but cannot change them, and has no hook
that decides whether pi compacts. Its only lever is `ctx.compact()`, which
runs pi's manual compaction: it first calls `abort()`, which cancels an
active run, and reports `compaction_start.reason` "manual". PiS calls it at
`turn_end` and `tool_execution_end`, which in pi 1.6 to 1.8 cancels the run
it means to help. During a manual compaction pi refuses a prompt ("Cannot
submit a prompt while compaction is in progress"); during its own threshold
compaction, which runs inside the run, it queues the prompt.

**Decision.** The setting `settings.CompactAt` is a percent of the model's
context window: 0 (default) leaves compaction to pi's limit; otherwise 50
to 95, chosen in Settings → Sessions from 50, 60, 70, 80, and 90. A missing
key loads as 0, so the schema version stays. `Manager.Start` passes it as
`BRANDY_AGENT_COMPACT_AT`, so it applies to sessions started afterwards.
The bridge checks only after an `agent_settled` with `aborted: false`, after
pi's own post-run check. It decides on the next macrotask (`setImmediate`),
after pi has finished emitting the event and started the work it deferred
during it, and only when `ctx.isIdle()` and no message is pending then. It
calls `ctx.compact()` when `ctx.getContextUsage().percent` is at or above
the threshold, unless: pi's `compaction.enabled` is false (the Auto-compact
switch turns off both limits); a `session_before_compact` from pi arrived
during the run (since its `before_agent_start`, which pi emits after its
pre-prompt check; pi already compacted or tried); the last reply failed or
was aborted; the size is unknown (`percent` null, as right after a
compaction); the branch ends in a compaction ("Already compacted"); or pi's
`prepareCompaction` would find nothing to summarize ("Nothing to compact").
For the last, the bridge repeats pi's cut point (`hasSomethingToCompact`):
it walks back from the newest message, adding pi's estimate (four
characters per token), until the kept messages reach `keepRecentTokens`
(model override, ordinary value, default 20,000), moves to the next user or
assistant message, and compacts only if a message before that cut follows
the newest summary, or the cut splits a turn. A first message larger than
`keepRecentTokens` therefore starts nothing, even when the context is over
the threshold. Command output kept out of context (`!!`) counts nothing,
as in pi 1.8; pi 1.6 counts it. Counting less makes the walk reach
`keepRecentTokens` later and the cut land earlier, so on pi 1.6 the bridge
can only skip a compaction pi would run, never start one pi refuses. A
check that throws (it runs outside pi's handler isolation, where a throw
would end pi in RPC mode) clears the status and shows an error notice
instead. The call is not awaited. Before the call the bridge sets the status
`brandy-agent:compaction` to the threshold and clears it when the compaction
ends; the page labels a "manual" `compaction_start` under that status as
"threshold" and hides the status from the extension rail. A failed or
stopped threshold compaction stays visible like any compaction error, and
the bridge tries again only after a newer compaction entry exists. While a
manual-path compaction runs (pi's reason "manual"), the page's `send` waits
for `compaction_end` and then sends, as pi delivers a message queued during
its own compaction.

**Consequences.** Between runs the context drops to pi's summary plus
`keepRecentTokens` once it reaches the threshold; within a long run only
pi's own limit applies, which pi handles between turns without cancelling
anything. There is never a second compaction for the same run, because
pi's own compactions come first and leave the size unknown. A compaction
between runs (the user's, or pi's check before a prompt) does not count for
the run after it. Deciding after the event means that a prompt or a
triggering message another extension sends from `agent_settled`, which pi
defers until the event ends, has started its run by the time of the check,
so the bridge skips; deciding within the event would make pi drop that
prompt (refused, unanswered) or start that message's run beside the
compaction, since pi's deferred `sendMessage` does not check for one. The
same holds for an RPC prompt that arrives before the check. A prompt that
arrives after the check is refused by pi; the page holds it like a prompt
sent during the compaction. One case remains: a prompt whose preparation
(another extension's asynchronous `input` handler, or an auth check that
does I/O) is still pending at the check is not visible to the bridge
(`ctx.isIdle()` is still true), and pi then starts its run beside the
compaction; brandy does not register such handlers. Each
compaction is a model request the user did not start; the setting is off
by default and its description says so. The compaction row reads "The
context reached the compaction threshold" for both pi's limit and brandy's.
A message the user sends right after a reply is held while the compaction
runs: the composer shows "Sends after the compaction · Esc cancels" and is
read only, so what is sent is what the user sees; Esc or the cancel button
keeps the message in the composer unsent. The page recognises pi's refusal
of a prompt that reached pi just after the compaction started and holds
that prompt the same way. pi's answer and its compaction events reach the
page in no fixed order, so the page counts the compactions it has seen end
(`blocksEnded`) and holds a refused prompt until one ends after that prompt
was sent: one whose start came later, or none, if a compaction that failed at
once already ended. Then the prompt goes again; a further refusal holds it
again, so each attempt follows a compaction end and cannot loop. pi also
refuses prompts during a tree navigation, which sends no event; the page
holds a message while its own navigation runs (`navigating`) and counts the
navigation's end the same way. A refusal neither explains, such as another
extension's navigation, stays held until Esc. Files cannot be attached while
a message is held: the composer refuses a paste, drop, or pick with a notice,
since the message sent is the one shown. A reply that alone exceeds the
threshold still waits for pi's limit. `TestThresholdCompactionRealPi` checks against pi 1.6.0
and 1.8.0 that the compaction starts after the run's last reply with the
run not aborted, happens once, adds nothing after pi's own compaction,
starts nothing when the only prompt exceeds `keepRecentTokens`, and that pi
refuses a prompt while it runs. The bridge requires
`pi.getSettings`, `ctx.getContextUsage`, `ctx.compact`, and
`ctx.hasPendingMessages` (ADR-030).

**Alternatives.** Expose `compaction.reserveTokens` in brandy's settings
and write pi's `settings.json` (no double compaction and safe within a
run, but an absolute reserve suits one window size only; a share would
need a `modelOverrides` entry for every model, and new models would have
none). Call `ctx.compact()` at `turn_end` or `tool_execution_end` as PiS
does (cancels the run). Await the compaction in `agent_settled` (pi defers
prompts that arrive during that event and never answers them if they then
fail, so Go waits out its timeout). Decide synchronously within
`agent_settled` (the compaction starts before pi reads the next RPC
command, but a prompt or message deferred during the event is lost or runs
beside the compaction). Compare only the tokens after the newest summary
with `keepRecentTokens` (cheaper, but pi refuses when its cut lands on the
first message after the summary, and the user saw "Nothing to compact").
Disable sending while a manual-path compaction runs (the user would have to
send again afterwards).

## ADR-039 — One app instance; a page reload stops the page's sessions

**Context.** Each open session is a pi process that Go's agent manager
owns, and pi lets two processes write one session file (P-008). Nothing
stopped a second app instance: a double launch on Windows or Linux, or the
executable started again directly on macOS, ran a second manager over the
same profile, which could resume the same file. A page reload (View →
Reload, Reload window on the error screen) starts a page that knows none of
the running sessions. It reopened only the last selected saved chat; every
other session ran on unseen, spent tokens, held its approval requests, and
counted in the quit prompt. Reattaching a new page to running sessions
needs a snapshot of each session, sequence numbers, and a resync on gaps
(#20); the project decided not to build that.

**Decision.** `main.go` calls mygo's `RequestSingleInstanceLock` right
after `SetName`, before the profile is touched. A later launch hands its
command line to the running instance and exits. The launch, the running
instance's `OnSecondInstance`, and a Dock click with no visible window
(`OnActivate`) all reveal the one window: restore and show it, wait while
it is still loading, or open it when none is open. A second launch during
startup therefore opens no second window, and a minimized window is
restored rather than joined by another. mygo keys the lock by the app identifier and name, so the `mygo dev`
build (`<identifier>.dev`) and a `go run` build hold other locks than the
packaged app. The main window counts the documents its page commits
(`Page.OnDidNavigate`); on every commit after the first it calls
`agent.CloseAll`. That detaches every registered session at once and closes
the processes in the background as Close does (stdin, then a kill after the
grace period, P-007); the manager keeps starting sessions. View → Reload
stays in the menu.

**Consequences.** A reload stops runs the user started: a reply in
progress ends and pending approvals go away. Saved chats stay on disk and
can be resumed; the reloaded page reopens the last selected one, and that
start waits for the old writer of the file, which `CloseAll` left tracked as
closing. The order holds without a handshake: mygo commits the navigation
on the main thread, cancels the old page's calls, and only then fires
`OnDidNavigate`, and every call of the new page is received after that. A
`Start` the old page left running has either registered its session, which
`CloseAll` closes, or is refused by its cancelled context. Navigations
within the page (`history.pushState`, fragments) and Vite's hot module
replacement commit no document and stop nothing; Vite's full reload in
development does. A crashed web content process that is reloaded counts as
a reload. All sessions belong to the one main window; a second window would
need its own bookkeeping. Two writers are still possible across instances
with different identifiers, such as `bun run dev` beside the installed app,
which share `~/.brandy-agent/`.

**Alternatives.** Reattach to running sessions after a reload with a
snapshot and sequence numbers (#20; larger than the problem it solves now).
Remove View → Reload (the error screen still has to reload, and developers
use it). Lease files next to session files (would also cover the dev build;
needs stale-lease handling after a crash). Close on `OnDOMReady` (it also
fires when Back or Forward shows a cached page, which kept its state). Close
from the page with an IPC call at boot (exposes a close-everything method to
the renderer, and the page's own start could already be in flight).

## ADR-040 — Slim old turns through the bridge, then through pi's context_edit

**Context.** Old tool outputs, images, and thinking fill the context of a
long chat, and compaction is a model call that rewrites everything older
than `keepRecentTokens` into a summary (#303). PiS's `/pis-shake` replaces
old tool outputs with placeholders and strips images and thinking in
`pi.on("context")`, but keeps the choice in memory (a restart sends the full
messages again), always keeps the last four request messages, and has no
interface. pi's `context_edit` with a `replacement` replaces only an entry's
content, and its projection, compaction, branch summaries, and brandy's
"Edited in context" marks (ADR-035) honor it; as for deletion (ADR-037),
pi 1.6 to 1.8 accept it only as a draft returned from `turn_end` or
`agent_before_settle`. Providers need every tool call answered by its
result, and some (Anthropic, DeepSeek in thinking mode, OpenAI reasoning
items) need the thinking or its signature of the assistant messages of the
turn in progress, not of earlier turns.

**Decision.** The user slims on request, only while pi is idle: the bridge
command `/brandy-agent-slim <keep>` (Go: `Agent.SlimContext`, `keep` 1 to
100) slims every turn before the most recent `keep` turns, where a turn
starts at a user message in pi's projection. For each projected entry that
`context_edit` accepts and that projects to one message, `slimContent`
replaces a tool output of 1,000 characters or more (with its images) by one
text placeholder that names its size and says the tool can be run again,
replaces any other image by a text placeholder, and removes the thinking
blocks of an assistant message only where the provider accepts an earlier
turn without them. That is an allowlist of pi APIs, checked against pi-ai
1.6 and 1.8, and conservative because a slim cannot be undone once pi
holds it. `google-generative-ai`, `google-vertex`, and
`mistral-conversations` send the text and tool calls on their own
(Gemini's thought signatures sit on those parts, which stay).
`anthropic-messages` and `bedrock-converse-stream` do the same for Claude,
recognized by a `claude-` segment at the start of the stored model id or
after a provider prefix (`anthropic.claude-…`, `us.anthropic.claude-…`,
`anthropic/claude-…`); these APIs also carry DeepSeek, MiniMax, and Qwen
(Fireworks, Vercel's gateway, Bedrock), so any other model, a missing id or
an inference profile ARN included, follows the chat completions rule. On
`openai-completions` only a message without tool calls loses its thinking:
pi replays it as `reasoning_content` or `reasoning_details`, and hosts such
as DeepSeek, Moonshot, and Xiaomi MiMo reject an assistant message with
tool calls that lacks it, while pi detects only DeepSeek. Every other API
keeps its thinking: the OpenAI Responses APIs (`openai-responses`,
`azure-openai-responses`, `openai-codex-responses`) and `pi-messages` (the
Radius gateway, which serves GPT models) replay it as a reasoning item, and
OpenAI rejects a message or function call whose paired reasoning item is
missing; an unknown API may do the same. Redacted thinking (an opaque
payload, for example from OpenAI models on Bedrock) stays, and so does
thinking whose message would keep no block pi-ai sends (non-blank text, a
tool call, or that redacted thinking), since pi-ai would drop the empty
message and two user turns would meet. The counts, and so the preview, include only the thinking that goes. It
never removes a message or a tool call, so pairing holds, and it never
changes user text, assistant text, or tool call ids, arguments, and
signatures.
The bridge records the slimmed entries and the counts as a custom entry
`brandy-agent-slim` `{ ids, keep, tools, images, thinking, tokens }` with
`pi.appendEntry`.

Until pi holds its own edit, the bridge applies the record itself with the
machinery of ADR-037: `context` slims the matching request messages (after
pending deletions have been removed, matched against the projection without
them; a message whose entry is ambiguous stays whole, since slimming only
saves space), `session_before_compact` slims the messages pi summarizes,
and `session_before_tree` slims copies of the entries a branch summary
reads. At the next `turn_end` or `agent_before_settle` it returns one
`context_edit` draft per slimmed entry whose replacement is the slimmed
projected content; an entry is pending while no `context_edit` of it
follows the record. A pending deletion of the same entry wins.

The page learns what slimming would take out from the bridge, which
publishes `brandy-agent:slim` `{ turns: [[age, tools, images, thinking,
tokens], ...] }` at session start, after each run, compaction, tree
navigation, deletion, and slim; age 0 is the newest turn. The Slim context
dialog sums the turns at or past the chosen `keep` (1, 2, 3, 5, or 10; 2 by
default, so the follow-up to the latest exchange still finds the output it
refers to) and disables Slim when nothing would change or pi is busy. The
record becomes a "Context slimmed" transcript row.

**Consequences.** Slimming survives a restart before the next turn (the
record is on the branch) and after it (pi's own edits), the slimmed content
is what compaction and branch summaries read, and the rows pi edited carry
"Edited in context" once pi holds the edits. `TestSlimContextRealPi` checks
on pi 1.6.0 and 1.10.0 that the next request carries the placeholders, no
reasoning of an old final reply, and the reasoning of an old tool call,
keeps the newest turn and tool pairing, that pi then holds a
content edit for each slimmed entry, that both restarts keep the slim, and
that a compaction summary reads the slimmed messages. Like deletion, a slim
is branch-local and sits at the leaf of the moment it was made; a fork or a
tree navigation to an older entry sends the full messages. There is no
undo: a pending slim could be cancelled like a deletion, but after the
commit undoing needs another content edit, and the original content stays
on screen and in the file. The next request no longer matches the cached
prompt prefix; on an OpenAI Responses API, from GPT-6.2 on, OpenAI also
withholds the replayed reasoning that follows the edited input
(`prefix_mismatch`), so the model loses that reasoning as well as the
cache. The context percentage changes only after the next reply,
because pi reports usage from the provider. A run that an extension started
without a user message counts with the turn before it, which keeps more;
a steering message sent during a run starts a new turn, which keeps less
of that run (pairing still holds, since no message or call is removed). A
`!` command's output is not slimmed: `context_edit` does not accept a
`bashExecution` entry. Token counts use pi's estimate (four characters per
token, an image as 1,200). The bridge uses no pi API it did not already
require; a `context_edit` draft with replacement content is accepted by pi
1.6 and 1.10, which the real pi test checks.

**Alternatives.** A request-time filter only, as in PiS (lost on restart
unless brandy keeps state, and compaction, branch summaries, other
extensions, and the transcript marks would not see it); keep the state in a
bridge record forever without native edits (every reader would need the
bridge's rules); slim automatically at a threshold (out of scope, and a
silent change to what the model sees is harder to explain than a
compaction); a fixed number of kept request messages (cuts a turn in half
and can strip the thinking of the turn in progress); drop small outputs too
(a placeholder costs about as much as a short output and loses it).

## ADR-041 — One command table for the menu, the shortcuts, and the palette

**Context.** A command lived in four places: a native menu item in `menu.go`,
a branch of the page's `runMenu` switch, a window shortcut in
`app/shortcuts.ts`, and a hand-written palette row in `App.tsx` with its own
id, label, and copy of the shortcut hint. Guards were split too: Find in chat
and the reply jumps checked for a modal dialog inside their callbacks, so a
new surface had to know to call those and not the setters (#25).

**Decision.** `frontend/src/app/commands.ts` holds the table `commands`. Each
entry names the command id (the `emit` name in `menu.go` for a menu item),
its page label as a `t()` key, its shortcut spec, whether only the native
menu listens for that key (`windowKey: false`, Close session's `Mod+W`), its
native menu submenu and English label, its palette row (group, icon, label
when it differs, detail, `afterClose`, and a `visible` predicate on the login
support and the preview page), whether a modal dialog blocks it, and `run`,
written against a `CommandContext` that App provides (open a dialog, start a
chat, toggle a panel, and so on). The native menu, the window keydown, and
the palette all go through `runCommand`, which applies the modal guard and
reports an id the table lacks. The palette rows, the palette hints, the
window shortcuts, and the top bar's `⌘K` hint are derived from the table.
`menu.go` stays hand-written: its layout (separators, role items, the Help
menu) is Go's, and `app/commands.test.ts` reads it and fails when its emit
items differ from the table in id, submenu, English label, or accelerator, or
when `menuZh` differs from the page's Chinese for the command's label.

**Consequences.** Adding a command is one table entry, plus a `menu.go` line
and a `menuZh` entry for a menu item; the tests name what is missing. The
table test also checks that every command is reachable from at least one
surface, that no two shortcuts match the same keydown on macOS, Windows, or
Linux, that every label and group is translated, and the palette's row order
for each environment. `menu_test.go` still checks the Go menu on its own
(both languages, roles, golden accelerators), so a Go-only run catches menu
mistakes but not a drift from the table; the full gate runs both.

**Alternatives.** Generate `menu.go`'s items from the table (a build step and
a freshness check for one file, and role items and separators would still
be Go's); a JSON table embedded in Go and imported by the page (palette icons
and `run` cannot live in JSON, so the page would keep a second table); keep
the separate lists with more cross-checks (each new command still edits
four places).

## ADR-042 — Stage hunks and commit the index from the Changes panel

**Context.** #303 asks for staging, commit, and review in the Changes panel;
this decision covers staging and commit. Until now the only Git writes were
Revert and the worktree commands, and every command ran with hooks and
`core.fsmonitor` turned off (ADR-021). Hunk staging needs patches applied to
the index, and a commit can run more programs from repository and user
configuration than any read: the `pre-commit`, `prepare-commit-msg`,
`commit-msg`, and `post-commit` hooks, a signing program (`gpg.program`,
`gpg.ssh.program`, `gpg.x509.program`, which a repository's own configuration
can name), and automatic `gc` or `maintenance` in the background. PiS stages
hunks by applying patch text the page sends, which lets the page write any
patch to the index or working tree, and commits a selection of files through
a temporary index file.

**Decision.** Staging and commit run through `internal/gitx/run.go` like every
other Git command, only in a trusted project, with the ADR-021 hardening.

- **Hunks are named, not sent.** `Git.Hunks` returns the unstaged (index to
  working tree) and staged (`HEAD` to index) hunks of one changed path, read
  with fixed diff options that override `diff.noprefix`,
  `diff.mnemonicPrefix`, `color.*`, `diff.context`, `diff.interHunkContext`,
  `diff.renames`, and `diff.submodule`. Each hunk's id is a SHA-256 of the
  side, the file's diff header with both full blob ids (`--full-index`), and
  the hunk text. `StageHunks`, `UnstageHunks`, and `DiscardHunks` take a path
  and ids, read the same diff again, and refuse the whole call as stale when
  any id is not in it; so any change to the file since it was shown, by pi or
  anyone, refuses rather than applies something the user did not see. The
  patch is rebuilt from git's output (the chosen hunks in file order, the line
  numbers of the side the patch does not apply to shifted by the hunks left
  out, file mode lines dropped) and fed to `git apply --whitespace=nowarn
  --no-ignore-whitespace` on standard input: `--cached` to stage, `--cached
  --reverse` to unstage, `--reverse` to discard in the working tree. `git
  apply` is atomic and refuses paths outside the repository or behind a
  symbolic link. The page never supplies patch text.
- **What is whole.** A side is offered only as a whole file, with the reason,
  when it is untracked, conflicted (any unmerged entry), binary, a new or
  deleted file (including `git add -N`), a staged rename or copy, a submodule,
  a symbolic link, larger than 2 MiB, or anything else the parser does not
  recognise. `StageFile` runs `git add -- <path>` for one status entry
  (an untracked folder entry such as `dir/` included); `UnstageFile` runs
  `git reset -q -- <path> [<old path>]`, which also works before the first
  commit and unstages a rename's both paths. A conflicted entry is refused by
  both: resolve conflicts outside brandy. A mode change is left out of hunk
  staging and noted; staging the whole file includes it. CRLF content and
  `\ No newline at end of file` stay as git printed them.
- **Discard is confirmed and not undoable.** Discarding hunks changes only
  the working tree, never the index, and the dialog asks first with the same
  danger confirmation as Revert. brandy keeps no copy.
- **Commit records the index as it stands.** `Git.Commit(workspace,
  message)` requires a non-blank message of at most 64 KiB without NUL, and
  refuses when nothing is staged, an entry is unmerged, or a merge, rebase,
  cherry-pick, or revert is in progress (concluding one is out of scope). It
  runs `git -c commit.gpgSign=false -c gc.auto=0 -c maintenance.auto=false
  commit --no-verify --no-gpg-sign --quiet --cleanup=whitespace -F -` with
  the message on standard input, so `#` lines stay. The author and committer
  are the user's Git identity; brandy adds no trailer. A missing identity is
  reported as such.
- **No hooks.** `core.hooksPath` stays the null device and `--no-verify` is
  passed: the commit is what `git commit --no-verify` makes. A hook is a
  program the repository or a tool such as husky installed; ADR-021 lets only
  filters run after trust, because turning them off breaks LFS, and a hook
  would add arbitrary programs with no time bound (brandy's own pre-commit
  runs the full check for minutes, past the 8-second limit) and output the
  panel cannot show. The commit box says hooks do not run.
- **No signing; signing configuration refuses.** Signing would run a program
  that repository configuration can choose and may wait for a passphrase.
  When `commit.gpgSign` is true, Commit refuses and says to commit in a
  terminal, instead of making an unsigned commit the user's configuration
  forbids.
- **No temporary index.** "Commit selected hunks" is staging the hunks and
  committing. A temporary index (PiS) needs `GIT_INDEX_FILE`, which `run`
  removes on purpose, leaves the real index behind the new `HEAD` unless it is
  rewritten too, and adds a file to clean up after a failure.
- **No run check.** Like Revert, staging and commit do not wait for pi to
  finish a run; the stale check refuses hunks pi changed meanwhile.

**Consequences.** Hooks that enforce a project's rules (formatters, commit
message linters) do not run for commits made in brandy, and a repository that
requires signed commits needs a terminal. A refused stale call makes the
dialog read the hunks again. Amend, commit of chosen files without staging,
push, and pull requests are not offered. Clean filters still run for `add`,
for `reset` and `commit` (their index refresh reads stat-dirty entries), and,
with smudge filters, for `apply` in the working tree, as for `status` and
`restore`. A commit stopped by the 8-second limit can leave a stale
`index.lock`, which then blocks Git until it is removed; Diff and Revert
share this exposure.

**Alternatives.** Apply patch text from the page after checking its headers
(PiS; a page bug or a compromised renderer could write arbitrary content);
run the user's hooks with a longer time limit (programs from repository
configuration after trust, with output the panel does not show); sign with
the user's configuration (a repository can name the signing program; the
passphrase prompt may hang); commit unsigned when signing is configured
(silently breaks the user's policy); line-level staging (more state to keep
in step with the diff, for a first version).

## ADR-043 — Always allow: exact shell commands saved per trusted project

**Context.** #303 asks for persistent permission rules and "Always allow",
as PiS has them (`internal/permissions/rules.go` and `grants.go`, passed to
its bridge as `PIS_RULES` and `PIS_GRANTS_FILE`). brandy's grants lived only
in the session (ADR-010), so a command the user approves every day asked in
every new chat. PiS's design does not fit brandy's model as it is: its
bridge appends grants itself to one global file, keys them on the tool and
command or path, applies them before its policy, and its rules include
tool-wide `allow bash` lines. In brandy that would let a saved grant cover a
floor call (ADR-026), let a grant from one project apply in every other one,
including folders the user never trusted (ADR-021), and bring back a
global allow that Ask all's removal (ADR-010) was meant to rule out.

**Decision.** One addition: the approval dialog can offer **Always allow**
(protocol value `Always allow`, shown as "Always allow in this project"),
and Settings → Approvals lists the saved commands with Remove and Remove all.
There are no user-written rules.

- **What a grant is.** One exact shell command (`bash` or `powershell`), byte
  for byte, in one project (the trust key, `trust.Key`). There is no pattern,
  prefix, normalization, or wildcard, so a grant covers exactly the text the
  dialog showed. Edits, reads, and extension tools are never saved: their
  dialog does not show the whole input, and the floor already covers their
  risky cases.
- **What may be saved.** `savable()` in the bridge: a project-local package
  change and nothing else. The call has no floor code (in any mode, not only
  Auto), its only risk code is `destructive:package_change`, and the whole
  command is `npm`, `pnpm`, `yarn`, or `bun`, then `install`, `add`, or
  `remove`, then words separated by single spaces, each a flag from a short
  list that keeps the change in the project (`-D`, `--save-dev`,
  `--frozen-lockfile`, …) or a registry package name with an optional
  version (`left-pad`, `@scope/name@^1.2`). There is no `-g`, `--global`,
  `--location`, `--prefix`, `--cwd`, or `-C`, no path, URL, or Git spec, no
  name or version ending in `.tgz`, `.tar`, or `.tar.gz` (npm installs it
  from a file), no version starting with `.` (npm reads `x@..` as a path), no `*` in a version (bash expands it against file names), no
  alias such as `npm i`, no shell syntax, and no control or format
  character. Everything else asks every time: the whole floor, any command
  that reaches outside the project (`outside_command`, reads included: a
  read can send a credential file elsewhere), machine-wide installs (`pip`,
  `brew`, `cargo`, and global npm, pnpm, bun, and yarn installs:
  `destructive:package_install`; since #334 also `link`, `config set`,
  `corepack enable`, `pnpm env use`, and the other commands ADR-010 lists,
  however they are quoted), publishing, recursive deletes, destructive
  Git, recursive permission changes, programs run through options
  (`rg --pre`), and any risk code added later. The check runs again at every
  match, so a grant written by hand or saved under an older policy cannot
  cover a call the current policy does not save.
- **Where it applies.** Go passes `BRANDY_AGENT_GRANTS_FILE` and
  `BRANDY_AGENT_GRANTS_WORKSPACE` only when `trust.Info.GitAllowed` holds:
  the user trusted the folder in brandy (or pi's `trust.json` approves it)
  and its resources are unchanged. A folder that is effective only because pi
  loads nothing from it gets no saved grants. Both variables are always set,
  empty otherwise, so the user's environment cannot supply them. Without both
  values the bridge neither applies grants nor offers Always allow, and asks
  as before. A grant matches only its exact workspace key, not a parent or a
  subfolder.
- **Order in `tool_call`.** Plan-mode block; gate off or Full access; session
  grant; `classify` with no risk runs; **a saved grant runs** (only when
  savable); in Auto the floor and the AI check; the dialog. A saved grant
  therefore also spares the AI check, like a session grant.
- **Who writes.** Go only (`internal/approvals`). The bridge only reads. When
  the bridge offers Always allow, Go remembers that request (id, tool, and
  command from the title it relayed, with the keys `tool` and `command`
  matched exactly, as the page reads them; a title that also has `Command`
  or `Tool` is not remembered; at most 32 per session). `RespondUI` acts
  only on `Always allow` to a remembered request: Go saves the grant from it,
  never from the page, after checking again that the session started with
  grants and the project is still explicitly trusted; only then does pi hear
  the answer. A failed save returns the error and leaves the request open. If
  pi then does not get the answer, Go removes the grant again when this answer
  added it. Every other answer, including the text `Always allow` to another
  extension's select, goes to pi unchanged. The bridge treats the answer as an
  allow for this call only, adds no session grant, and denies `Always allow`
  when it did not offer it.
- **Storage.** `approvals.json` in brandy's data directory, not in pi's
  profile, and never in session files: `{"version":1,"grants":[{workspace,
  tool, command, created}]}`, mode 0600, written through `atomicfile` under
  its `<path>.lock` with a reload under the lock, at most 200 grants and 1 MiB.
  Go and the bridge apply the same checks and apply nothing from a file that
  fails any of them (fail closed): not a regular file (a symlink counts),
  readable or writable by group or others outside Windows, larger than the
  limit, not JSON, a key other than exactly those above (Go matches them
  exactly too, so `Version` is not `version`), another version, or any
  invalid entry, such as a command with a control or format character. The bridge then notifies once
  per session (`GRANTS_DAMAGED`); Settings shows the reason and offers Reset,
  which keeps the file as `approvals.json.corrupt-<time>` and starts an empty
  list. Go never overwrites a damaged file.
- **Revocation.** The bridge reads the file at every call that would otherwise
  ask, so Remove and Remove all apply from the next call in every open
  session. A trust change applies, like `--approve`, to sessions started
  afterwards; a running session keeps the grants file it was started with
  until it is closed.

**Consequences.** The common "allow `npm install` here forever" case stops
asking, and nothing on the floor or outside the project can be saved. The policy reads the
command text: a saved `npm install` runs whatever `package.json` scripts do,
as it did when the user chose Always allow. Saved commands are listed in
plain text in brandy's data directory. A grant made in a trusted project
stays in the file after the project is no longer trusted but applies nowhere
until it is trusted again. Every call that would ask reads one small file.
Another extension in the same pi could send a select that looks like an
approval and offers Always allow; the user still has to choose it, and the
bridge checks `savable()` again before any saved grant applies.
The bridge adds no pi API; the dialog gets one more option, which
`TestAlwaysAllowRealPi` checks on pi 1.6.0 and 1.10.0 with the save, the
match in this and a new session, the revocation in a running session, and
the untrusted case.

**Alternatives.** User-written rules as in PiS: an `allow` rule is a pattern
that matches more than the user saw, `allow bash` is a tool-wide allow-all
(what Ask all's removal excluded), and `deny`/`ask` rules, which would only
tighten, add a parser and a second policy language for little gain; left
out until a concrete need. Let the bridge write the file (PiS): another
writer in pi's process, which any extension there could imitate, and a
second lock implementation. Let the page send the grant (the page could save
a command pi never asked about). Save edits and other tools (their dialog
shows only the path). Normalize whitespace or match prefixes (a prefix of
`ls` matches `ls; rm -rf ~`). One global list (a grant would follow the user
into untrusted folders).

## ADR-044 — Read-only review of changes with a checked verdict

**Context.** #303 asks for review in the Changes panel; ADR-042 covered
staging and commit. A review asks pi to read a set of changes and report
what is wrong. Three things can go wrong: the review run changes files (a
"review" that edits is not a review, and the user did not approve edits),
the diff pi sees is not the one the user chose (a page bug or a compromised
renderer could send any text, and repository content can carry
instructions), and the result the page shows is not grounded in the diff
(findings on files or lines that were never shown, or an "approve" that lists
blocking problems). PiS builds the diff in the page and trusts the model's
reply text.

**Decision.** Go reads the diff, the bridge runs exactly one read-only run,
and a verdict is shown only after the bridge checks it against that diff.

- **Go owns the diff.** `Agent.StartReview({sessionId, target, base})` takes
  the project from the session, never from the page, and reads it with
  `gitx.Review` through `run.go` behind the ADR-021 trust gate, with fixed
  argv. Targets: uncommitted (`HEAD` to the working tree, with untracked text
  files), staged (`HEAD` to the index, also before the first commit), and
  branch (`merge-base(base, HEAD)` to `HEAD`). A single commit is a branch
  review with base `HEAD~1`.
- **The base is data, not an option.** It is refused before any git runs when
  it starts with `-`, holds whitespace or control characters, is not UTF-8, or
  is longer than 200 bytes, then resolved with `rev-parse --verify --quiet
  --end-of-options <base>^{commit}`; later commands get only object ids.
- **Bounded, and the cut is told.** The diff is read with fixed format
  options and cut at 200 KiB after the last whole hunk (`runCapped` drains the
  rest). Cut and left-out files are listed to the model and in the transcript
  row; the page also shows a warning toast.
- **Only Go starts a review.** Go sends `/brandy-agent-review start <json>`;
  `Manager.Prompt` refuses any message starting with that command, and the
  bridge accepts only Go's exact shape. The diff sits between markers with a
  random nonce per review and repository paths are JSON-quoted, and the model
  is told the diff is data.
- **Read-only for the whole run, by the plan-mode rules.** Review mode shares
  plan mode's restriction (`applyTools`): the read-only tools plus the
  verdict tool. In `tool_call`, before approvals, any other tool and any
  command plan mode blocks are **denied without asking**: asking would let a
  single click turn a review into an edit, and a user who wants edits can ask
  after the review. Read-only calls keep the session's approvals and the Auto
  floor unchanged (ADR-026); review mode never loosens them. Review mode ends
  only when the run settles (or on cancel while idle), not when the verdict
  arrives, so calls after the verdict in the same turn are still restricted.
  It is not restored when a session reopens.
- **The verdict is a tool call, checked.** `brandy_agent_review_verdict`
  (registered inactive; blocked outside a review) takes `{verdict, summary,
  findings[]}`. `validateVerdict` requires exact keys and types, text without
  control characters, each finding's path to be a file shown in the diff and
  its lines to lie inside one shown hunk, `approve` without `error` findings,
  and `request_changes` with at least one. A rejected verdict returns the
  reasons to the model; after three, the review ends without one.
- **The outcome is pi's entry, not brandy's file write.** The bridge appends
  a `brandy-agent-review-result` custom entry (`done`, `invalid` with reasons,
  `missing`, or `cancelled`); the page shows it as the result row and never
  treats an unchecked reply as a verdict. brandy never writes the session
  file.
- **API.** The bridge needs `pi.registerTool`; it joins `missingApis`, so a
  pi without it fails the handshake instead of running reviews without a
  checked verdict (ADR-030). `TestReviewRealPi` runs a valid and an invalid
  verdict on the minimum and latest pinned pi.

**Consequences.** A review cannot write through recognised tools and
commands, but it is a rule guard like plan mode, not a sandbox: an
interpreter or a command not recognised as writing can still change files.
Script runners and build tools that plan mode allows (`npm test`, `make`,
`bun run build`, `go test`) stay allowed, and they run the repository's own
code, which may be the change under review; text in the diff can try to make
the model run them (prompt injection), and only the session's approvals stand
in the way. Untracked symbolic links are shown as their target text and never
followed, so a link to an ignored or Git-internal file does not put its
content in the review; untracked files that cannot be shown are listed apart
from files the size limit left out. Verdict text may not hold control or
format characters (bidi overrides).
Findings outside the shown lines (for example in a file the cut left out)
cannot be reported as findings; the model is told to put them in the
summary. A review whose run never starts (no model, a provider error before
the first turn) can stay on until Cancel review; the panel offers it whenever
the chat is idle. Verdict reasons are shown in English, as the model got
them. Pull request access (`gh`, `glab`) is not part of this decision.

**Alternatives.** Build the diff in the page (PiS; the page could review
anything and claim it was the user's change); ask before each write during a
review (one click ends read-only, and approval prompts mid-review are noise);
end review mode when the verdict arrives (later calls in the same turn would
run with the normal tools); parse the verdict from the reply text (fragile,
and a reply can quote a verdict from the diff); a separate pi process for
reviews (doubles the startup cost and loses the chat's context).

## ADR-045 — Panel widths move the docking switches; resizing never overlays

**Context.** The sidebar (280 px) and the right panel (360 px) had fixed
widths, and docking switched at fixed App root widths, 900 and 1100 px, which
kept more than 620 px for the transcript beside the sidebar alone and more
than 460 px with both docked (#45). Making the panels resizable (#32) breaks
those minimums at fixed switches: a 400 px sidebar at a 901 px root would
leave 501 px. The interface size zooms the page, so the switches and widths
must be compared in zoomed CSS px (P-076).

**Decision.** Keep the transcript minimums and derive the switches from the
widths (`panelFit` in `lib/panel-widths.ts`): the sidebar docks above its
width + 620 px, the right panel docks beside it above both widths + 460 px,
and with the sidebar closed by the user the right panel docks above its width
+ 460 px while the sidebar would still dock. At the default widths this is the
900 and 1100 px layout unchanged. The resize handle limits a panel to the
widest width that keeps the open docked panels docked at the current root
width (`panelWidthLimit`), so a drag or a key never switches the layout; only
Enter or a double-click to the default may. Widths are CSS px before the zoom,
saved in brandy's `settings.json` (`sidebarWidth`, `rightWidth`) like the
other interface preferences, within 220–440 px and 280–640 px; out-of-range
or missing values load the default, so no schema version bump is needed.
While the edge moves only the root's CSS variable changes; React state, the
docking check, and the save follow when the drag ends or the keys pause.

**Consequences.** A wider panel overlays at a wider window: with a 440 px
sidebar it overlays at a 1060 px root instead of 900 px. The handle's
`aria-valuemax` depends on the window and the other panel, which the
separator pattern allows. Pointer deltas are divided by window width / root
width, which assumes pointer coordinates are unzoomed in both engines; this
was checked in Chrome only.

**Alternatives.** Fixed switches with each docked panel shrunk to the room
left (a panel would not keep the width the user chose, and the App would
re-render on every window resize to compute it); fixed switches and ranges
small enough to keep the minimums (none: the defaults already sit exactly at
the minimums); width as a share of the window (a zoom change would resize the
panels).

---

## ADR-046 — The compaction threshold is pi's per-model reserveTokens

Supersedes ADR-038 (#331).

**Context.** ADR-038 checked the threshold only after a run settled and then
called `ctx.compact()`, pi's manual compaction. In agent work one prompt is
often one long run of many tool turns, and the context grows inside it;
there only pi's own limit applied (87.5% of a 128k window, 98.4% of a 1M
window), so the setting did not act when it mattered. The manual path also
refused prompts while it ran, and the bridge repeated pi's cut point in
TypeScript (`hasSomethingToCompact`), a copy of pi internals that drifts
between versions. pi itself checks `contextTokens > contextWindow -
reserveTokens` between the turns of a run, before the next reply, and
compacts there without aborting; prompts sent meanwhile are queued.
`reserveTokens` resolves per model from `compaction.modelOverrides
["provider/model"]`, then the ordinary value, then 16,384. In pi 1.6 to 1.10
`compaction.reserveTokens` only decides when compaction starts; summary
requests use the model's output limit, and branch summaries have their own
`branchSummary.reserveTokens`.

**Decision.** `PiConfig.SetCompactAt` stores `settings.CompactAt` (0, or 50 to
95) and writes it to pi's `settings.json` as
`compaction.modelOverrides["provider/model"].reserveTokens` for every model
`pi --list-models` lists, under pi's settings lock. For a window `w` the
threshold is `w × percent / 100`. A model gets an override only when its
window is known, the threshold is at least `2 × keepRecentTokens` (resolved
as pi does), and the override makes compaction earlier than pi's own limit
(the reserve is larger than the ordinary `reserveTokens` or 16,384). Below
twice `keepRecentTokens`, what pi keeps after a compaction would reach the
threshold again within a turn or two, so such a model stays on pi's limit
and is not counted as applied; raising its threshold to that bound instead
(the first version of this decision) made a 64K window chosen at 50% compact
at 62.5% while Settings counted it. With pi's defaults (20,000 kept, 16,384
reserved) the reserve written is:

| Window | pi's limit | 50%     | 60%     | 70%     | 80%     | 90%     | 95%    |
| ------ | ---------- | ------- | ------- | ------- | ------- | ------- | ------ |
| 32K    | 48.8%      | none    | none    | none    | none    | none    | none   |
| 64K    | 74.4%      | none    | none    | 19,200  | none    | none    | none   |
| 128K   | 87.2%      | 64,000  | 51,200  | 38,400  | 25,600  | none    | none   |
| 200K   | 91.8%      | 100,000 | 80,000  | 60,000  | 40,000  | 20,000  | none   |
| 1M     | 98.4%      | 500,000 | 400,000 | 300,000 | 200,000 | 100,000 | 50,000 |

"none" on a 32K window and at 50% and 60% of a 64K window is the bound of
40,000 tokens; elsewhere the share is not earlier than pi's limit. The window
comes from the list's context column, rounded to a tenth of a K or M; the
threshold moves by at most `(1 − percent) × 5%` of the window (2.3 points at
50% on a 1,048,576 window). Output of `pi --list-models` with neither the
table's header nor pi's "No models available." notice is an error and
changes nothing, because an empty list removes brandy's overrides.
brandy records every value it writes in `settings.CompactOverrides` and
changes or removes an override only while it still holds that value; a
`reserveTokens` the user wrote is kept and reported (`CompactAtResult.Kept`).
Turning the setting off removes brandy's values and any object left empty,
and does not create a `settings.json` that was not there. After an action in
the app that changes pi's model list (a provider saved or removed, a
finished sign-in) the page calls `SetCompactAt` with `CompactAtStored` (-1)
in place of a percent (`modelsChanged`), and Go writes the threshold it has
stored, or nothing while it is off. `SetCompactAt` holds a mutex from
listing the models to saving brandy's settings and reads the stored percent
inside it: listing takes seconds, and a write that carried the page's
percent could otherwise finish after the user chose another value and put
the old one back. `SaveProvider` and `RemoveProvider` do not write the
threshold themselves, so a provider that was saved while the threshold could
not be written is reported as that, after the page has refreshed; the page
starts the write whenever `models.json` was written, also when reading the
configuration again failed. Settings shows the number of overrides in
`settings.CompactOverrides` whenever the threshold is on, Apply again writes
the stored percent once more, and both controls wait while a write runs.
The bridge no longer compacts, and
`BRANDY_AGENT_COMPACT_AT` and the `brandy-agent:compaction` status are gone;
the page shows pi's own reason, "threshold".

**Consequences.** pi compacts at the chosen share also in the middle of a
run, never aborts it, and queues a prompt sent meanwhile.
`TestThresholdCompactionRealPi` checks this against pi 1.6.0 and 1.10.0: a
tool turn's reply at 60% of the window is followed by `compaction_start` and
`compaction_end` with reason "threshold", then the run's final reply and
`agent_settled` with `aborted: false`. brandy writes pi's `settings.json` only
after these user actions, so a model that appears another way (a pi upgrade,
credentials added outside brandy) uses pi's own limit until one of them
happens or the user chooses Apply again; Settings says so. A model with a
small window is not affected by the setting (the table above). pi reads its
settings when a session starts, so a
change applies to sessions started afterwards. The model picker's
Auto-compact switch (`compaction.enabled`) turns compaction off as before.
A user-started compaction still uses the manual path, so the page still
holds a message sent during it (ADR-038's hold, `compactionBlocksPrompt`).

**Known limits.** The two files are not written as one transaction: pi's
`settings.json` first, then brandy's `settings.CompactOverrides`. If the
second write fails, `SetCompactAt` reports it and pi's file holds values
brandy has no record of. Choosing the same share again adopts them, because
they equal what brandy would write; choosing another share or turning the
setting off treats them as the user's, keeps them, and names them in
Settings, and they have to be removed from pi's `settings.json` by hand.
Settings names at most three kept models and counts the rest. A threshold
stored by a build that did not write pi's settings shows "Applied to 0
models." until Apply again. brandy has no sign-out; overrides for models pi
no longer lists stay until the next write removes them. Two actions in the
app that can change pi's model list do not start a write: adding or removing
an extension path or a package (an extension can add or remove models with
`registerProvider`), and choosing another pi executable; Apply again covers
them. With a damaged `models.json`, pi still exits with code 0 and lists
only its built-in models, so a write then removes brandy's overrides for the
custom providers' models; after repairing the file, choose Apply again.

**Alternatives.** Keep the bridge and add a `compaction` boundary draft at
`turn_end` (no abort, but the bridge would still have to choose the cut and
generate the summary; pi exports `findCutPoint` and `compact` but not the
projection-aware `prepareCompaction`, so pi internals would be copied
again). Read exact windows from a session's `get_available_models` (needs a
running session; the list's rounding is small enough). Rewrite the overrides
at every app start (writes pi's settings without a user action). Write the
threshold again inside `SaveProvider` and `RemoveProvider` (a failure after
`models.json` was written made the whole save look failed; a result type for
it would widen the IPC surface, and a sign-in has no such call). Leave the
percentage out and rely on pi's limit (the request in #303 stays open).
