# Testing

[English](testing.md) | [简体中文](testing.zh.md)

brandy has six test layers: frontend unit tests, bridge tests, Go tests, the browser smoke, real pi tests, and manual QA.

Full gate:

```sh
bun run check
```

Frontend only:

```sh
bun run test
bun run test:bridge
bun run check:web
bun run test:smoke
```

`bun run test:smoke` is not in `bun run check` or the pre-commit hook: it needs Google Chrome and a free port, and adds about half a minute. CI runs it; run it yourself after interface changes. See [Browser smoke](#browser-smoke).

## Layers

| Layer | Command | Coverage |
|---|---|---|
| Frontend unit | `bun run test` | Session state, transcript, i18n, questions, todos, subagents |
| bridge | `bun run test:bridge` | Approval rules, plan mode, path checks |
| Go unit | `go test ./internal/... .` | Settings, trust, sessions, MCP, pi configuration, files, Git, auth, process, menu labels |
| Release script | `sh scripts/test-release-verify.sh` | Draft asset checks in `scripts/release.sh` against synthetic drafts and a stub `gh`; release candidate versions in `publish` and the suggested version |
| Release helpers | `bun test scripts/release-*.test.ts` | Packaged notices, installer payloads against the update archive, Debian and rpm metadata, release asset staging and assembly (including the update key check), release candidate update notes |
| Workflows | `bun test scripts/workflows.test.ts` | Actions pinned to commit SHAs; the release waits for the full CI; the update key only in the npm-free `package.yml` step; CI packages with a disposable key and no secrets; the signing step's script under each mode. Built-in failing examples show each rule catches its regression |
| Go test report | `bun test scripts/go-test-report.test.ts` | The Windows skip check: failed test output, unlisted and stale skips, package-level skips ignored, no comparison when a package has no result, subtest names with spaces, the build-tagged file list |
| Bun version pin | `sh scripts/test-bun-version.sh` | `scripts/check-bun-version.sh` against copies with injected drift in `packageManager`, workflows, and docs |
| Browser smoke | `bun run test:smoke` | On the mock page in Google Chrome: loads without console errors, switches a chat, sends a message and waits for the streamed reply, runs a palette command by keyboard, an approval takes focus and is answered by keyboard, Settings by shortcut, English to Chinese, and axe on the start page |
| Real pi | `bun run test:real-pi` | The protocol contract against the pinned floor and latest pi: every RPC command Go sends, the `get_state` fields, the event fields the page reads, the bridge in a real session |
| Manual QA | `bun run dev` | Interface, tools, approvals, layout, and cross-platform behavior |

`bun run check` also runs:

- Go format check.
- Go build and vet.
- Go tests under the race detector (`go test -race`, which needs a C compiler).
- Release script, release helper, workflow, policy diff, and Go test report tests.
- Bun version pin check and its test.
- Vite+ format, lint, and type checks.
- Production frontend build.
- User documentation build in English and Chinese.

## Frontend unit tests

The config is `frontend/vitest.config.ts`. The environment is jsdom. Tests are in `frontend/src/**/*.test.ts`.

Current coverage:

- `store/chat.test.ts`: failed send restores the draft, close during start, late events after close, dialog dismiss, the new-chat draft and mode kept in the store. Streamed text and thinking deltas and a `tool_execution_start`/`update`/`end` read as many settled entries on a 2,000-turn history as on a 50-turn one.
- `components/ErrorBoundary.test.ts`: a failing child shows the fallback while siblings render, Try again and new data recover, a second failure switches to the restart copy, each catch is logged once, Copy details is redacted, Chinese copy, and `DialogBoundary` (config copy, settings path in the copied details, Escape closes, reopening retries).
- `components/AssistantMessage.test.ts`: a failing tool card or Markdown block leaves the rest of the message (the block falls back to plain text). Copy writes the Markdown source of every text block and confirms it, shows an error toast when the clipboard refuses, keeps the footer without a time or usage, puts the always visible time before the hidden Copy and usage and keeps it flush with the answer without Copy, is revealed with the usage details on hover and on focus inside the message (no `title`), is absent on streaming, folded, image-only, and blank messages, and is translated. The message is an article named by a level-2 heading with "pi" and its time (in English and Chinese), and Copy is named "Copy reply" while it shows "Copy".
- `components/SessionTranscript.test.ts`: user-message Copy writes the text and confirms it, and shows an error toast in English and Chinese when the clipboard refuses. Find in chat with sized rows in jsdom: a result outside the rendered window is rendered and marked current, Enter and Shift+Enter wrap, an IME Enter does not step, the result is announced after a step and once typing pauses but not per keystroke, Esc closes, restores focus, and is handled before the window's Esc, a streamed row keeps the current result and the scroll position, highlights do not change the message's DOM, the Chinese counter and labels, and one `findInTranscript` call per keystroke on 2,000 rows. Memoized rows: a row whose object is unchanged does not render again, a changed row does, and a language change renders the settled rows again (translated compaction and background-task labels, user and assistant render counts). Long transcript: 200 and 2,000 rows mount the same number of rows, at most the viewport rows plus twice the overscan. Semantics (with user-event): a user message is an article named "You, <time>" by its heading, its actions are "Copy message" and "Fork from here" (and in Chinese); the list is a region named "Messages" that Tab reaches before the first rendered message; a focused Copy button stays mounted and focused when the list scrolls away from its row, with at most one row beyond the bound, and the row is released once focus leaves; when an earlier row is removed, the focused row is found by id and keeps focus. The hidden heading is `select-none`.
- `components/Markdown.test.ts`: streamdown's code block buttons are named through `t()` ("Copy code", "Download file") and follow a language change. While a reply streams, settled code blocks are not highlighted again, and every option passed to `Streamdown` keeps its identity from one update to the next (P-100).
- `lib/transcript-search.test.ts`: what find in chat searches (and skips: thinking, folded preambles, tool calls, compaction), case folding, CJK, Markdown source, DOM ranges across formatting, a settled row folded only once, only the rebuilt row folded again after a tool update, and an inner scroll box scrolled to the match. `lib/transcript-viewport.test.ts` also checks that `reveal()` leaves follow mode. `app/App.remount.test.ts` opens find with Ctrl+F and checks that its Esc does not stop a running chat.
- `components/DialogDockBoundary.test.ts`: a dock that cannot render still answers pi with Cancel request, its request still times out, and the fallback's Cancel request returns focus to the composer.
- `lib/plan-approval.test.ts`: the plan card shows only with plan mode on, a published plan reply, and an idle session (no run, submit, compaction, retry, dialog, or queued message). `components/PlanApprovalDock.test.ts`: the region's name, button order, English and Chinese labels, no autofocus, one approval with every button disabled while it is pending, an error toast that enables them again, Keep planning, and Exit plan mode; focus moves to the composer when the card leaves after Approve and start or Exit plan mode, stays on the button when approving fails, and is left alone when it was elsewhere. `components/SessionAnnouncer.test.ts`: nothing is announced when a chat opens or across a switch; a new request is announced once with its heading and question, not on a re-render; "Plan ready", "Response finished", and "Run failed" only on a transition, never per streaming delta; each announcement clears the same region first, so a repeat is read again; messages in one frame are joined; Chinese text. `store/chat.test.ts` checks that `approvePlan` sends `/brandy-agent-plan approve <entryId>`; `lib/transcript.test.ts` and `lib/transcript-search.test.ts` check the "Plan approved" marker, loaded and live, and finding it in either language.
- `lib/ui-errors.test.ts` and `lib/support-report.test.ts`: redaction of quoted text, JSON snippets, paths, and URLs (relative paths stay), component names only, repeat collapsing, the 20-record cap, and the report layout.
- `app/root.test.ts`: pi events still reach the store while the root fallback shows, Try again remounts, and the subscription is made once. `app/App.remount.test.ts` mounts the real App: after the root's Try again, the settings notice is not repeated and the new-chat draft is kept.
- `lib/transcript.test.ts`: tool pairing, orphan tool results, live blocks, compaction, extension messages, Auto approval entries joined to tool cards on reload.
- `lib/transcript-folder.test.ts`: the incremental fold on a 2,000-entry history. For each event (text and thinking deltas, user and assistant `message_end`, `tool_execution_start`/`update`/`end`, toolResult `message_end`, approval, extension message, `compaction_end`) it counts entry and run reads and checks that only the allowed rows get new objects and that the result equals `foldEntries`. Also: a branch switch to entries with the same ids folds every row again, reset, the same result for the same inputs (StrictMode), and a seeded comparison with the full fold over 200 random sequences of 60 events (colliding call ids, orphan results, runs for unknown calls, random reloads). `store/session-reducer.test.ts` checks the invariant the fold relies on: appending events keep earlier entry objects and tool events keep the other runs.
- `lib/use-transcript-items.test.ts`: the hook under StrictMode shows each new entry when neither the live row nor the runs change, and folds every row again when the same entries return after no session.
- `components/DialogDock.test.ts`: structured approval requests rendered and translated (risk and floor codes, every AI check note, the model's reason as text), options answered with protocol values, and an unmarked Allow once/Deny select or a broken marker shown as an ordinary question. Keyboard and focus, with `@testing-library/user-event`: the request is a region named by its heading and described by the request; the options are a group named by the question with `aria-hidden` ordinals; a request that arrives with focus on `body` focuses itself, not an option, and a following Enter or Space answers nothing; a request that arrives while the composer has focus leaves it there (also an input request), and a text request that takes focus focuses its field; after an answer, focus moves to the next request or the composer, and a later request takes focus again unless the user typed in the composer or moved focus; Esc moves focus to the composer, leaves the request pending, and reaches the window handler with its default prevented; an IME Esc does nothing.
- `components/dialog-focus-return.test.ts`: the command palette, model picker, and rename dialog, opened from a focused composer, focus their field and return focus to the composer on Esc; a request that arrives while a dialog is open takes focus when Esc closes the dialog if focus was on `body` before, and leaves it on the composer that opened the dialog; a source guard rejects `autoFocus` in a file that renders `DialogSurface` (P-092).
- `app/App.focus.test.ts` mounts the real App: Esc in the dock leaves the request pending and the run going and moves focus to the composer; opening or switching chats announces nothing and a run that ends in the open chat is announced; Fork from here moves focus to the composer; the overlay sidebar focuses the tree's tab stop when it opens and returns focus to its toggle when `⌘B` closes it, and a choice in it moves focus to the composer; a docked sidebar row keeps focus when the opened chat's session gets a new key; the right panel sheet focuses its selected tab.
- `components/Sidebar.test.ts` (keyboard with `user-event`): the tree and each item named by its title through `aria-labelledby`, levels, `aria-expanded`, `aria-current`, the chevron, trash, checkbox, and meta text `aria-hidden` and out of the tab order; one tab stop that starts at the open chat and remembers the last item; Up, Down, Home, and End; Right and Left expand, collapse, and move between a project and its chats; Enter and Space open a chat or select a project; Delete and Backspace delete a chat and do nothing on a project, and after the deleted chat leaves the tree focus moves to a neighbour; selection mode with `aria-multiselectable`, Space toggling `aria-checked`, and no Delete; Down from the search field; the no-match status; an opened chat keeps focus when its session gets a new key. `lib/use-roving-tree.test.ts` is the key-to-move table.
- `components/dialog-focus-return.test.ts` also checks that one Esc closes the palette with a query typed and a row highlighted, and returns focus to the composer.
- `components/ToolCard.test.ts`: the Auto-approved badge, outside the header button, in English and Chinese. With user-event: Tab reaches the header, Enter and Space toggle `aria-expanded`, and `aria-controls` points to the shown body; the hidden status text reads Running, Failed, or Completed (and in Chinese); a card with nothing to expand has no button and no tab stop; Show all and Show less expose `aria-expanded` for the output. The status text is `select-none`; a call without a result in a stopped message reads Stopped with no spinner. `AssistantMessage.test.ts` checks that aborted and error messages pass `stopped` to their tool cards.
- `components/ExtensionStatusRail.test.ts`: statuses as a labelled list (only when there are statuses), pills as Tab stops before the widgets toggle with the source and full text as their name and in the shared tooltip, no `title`, the toggle's `aria-expanded`/`aria-controls`, Chinese label.
- `components/ui/focus-ring.test.ts`: shared controls (including the Thinking trigger, a button BubbleContent, and the attachment chip and its remove button) keep the global outline; no class string removes the outline, even behind a variant, and draws its own `focus-visible:outline-*` or `focus-visible:ring-*`, and none draws a translucent focus ring (`ring-*/NN`).
- `components/ui/autocomplete.test.ts`: the free-text Autocomplete in jsdom: combobox ARIA with focus kept in the input, every suggestion shown on open, filtering while typing and no list when nothing matches, a custom value kept on Enter and Tab, Enter and click commit a suggestion, Escape closes the list without clearing it or reaching the enclosing dialog and otherwise leaves the text and closes the dialog, and IME Enter commits nothing. `components/ui/combobox.test.ts` checks the IME Enter for `Combobox`.
- `components/ui/dialog-inputs.test.ts`: parses components with the TypeScript compiler API and rejects a native text-like `<input>` or a `<textarea>` in any component except `ui/field.tsx` and `Composer.tsx`, and a `<datalist>` or a `list=` attribute in any component. `MCPDialog.test.ts`, `PiConfigDialog.test.ts`, and `ModelPickerDialog.test.ts` check that dialog fields have names distinct from their example placeholders, in English and Chinese.
- `lib/i18n.test.ts`: translation fallback and interpolation, the language rule for OS tags (`localeOf`), and the shell-locale start (`initShellLocale`). `app/App.locale.test.ts` mounts the real App inside a Chinese shell and checks that no English text is ever painted, from the splash to the first boot render. `lib/mock.test.ts`: the preview's System language follows the browser's languages.
- `lib/i18n-coverage.test.ts`: source guards for the message table (no unused entry, matching placeholders, no hand-written language branch, no English literal in accessible names, `alt`, `title`, or placeholders).
- `lib/paths.test.ts`: `pathName` on Windows paths (drive, UNC, and `\\?\` roots, both separators) and POSIX paths, and a guard against splitting paths on `/` by hand.
- `lib/format.test.ts`: relative times in English and Chinese.
- `lib/questions.test.ts`: question parsing and answer matching.
- `lib/todos.test.ts`: todo state extraction.
- `lib/subagents.test.ts`: subagent call and result pairing.

When you add a test:

- Test at the behavior boundary.
- Mock IPC.
- Test failure paths and data-loss paths.
- Make sure the test fails when the behavior breaks.

`components/RightPanel.test.ts` mounts the right panel with a mocked IPC boundary. It checks that a project switch closes a pending revert confirmation without reverting, hides the previous project's rows while the next one loads or fails, ignores late responses, and keeps the selected tab. The tabs are a tablist with one tab stop and a panel labelled by the selected tab; arrows move focus and loop without selecting, Enter and Space select, and Home goes to the first tab. It also checks that the Files tab lists the first 300 files with a note, finds and opens a file beyond them through search, ignores results for an older query, and reports failed, empty, and capped searches. The Reveal tests check the button label, the joined path from the preview and the diff dialog, and the error toast when Reveal fails.

`components/Composer.test.ts` mounts the composer in jsdom and checks that IME confirmation Enter neither submits nor selects a suggestion. `CommandPalette.test.ts` and `PiConfigDialog.test.ts` (path fields) check the same for dialog fields (the palette also checks its combobox, labelled groups, options that are not tab stops, `aria-activedescendant` following the arrows in the rendered order, a clicked row, and the result count announced after typing pauses), and `lib/ime.test.ts` covers both IME signals. The tests dispatch synthetic events; verify native input methods in the desktop window.

## bridge tests

File: `internal/bridge/bridge.test.ts`.

The test uses Bun and a fake `ExtensionAPI`. Coverage:

- Destructive commands trigger approval.
- Plan mode blocks `mkdir` and `git push`, and allows a search or echo whose only hit is in its text.
- Plan approval: a planning run publishes its reply as `brandy-agent:plan-candidate` and a run start clears it; approve with that id restores the tools, appends `{plan:false}`, and sends one `brandy-agent-plan-execute` message with `triggerTurn`; a repeated approve does nothing; a stale id (newer reply, unanswered feedback, a `!bash` message) or a missing id only warns and keeps plan mode; another extension's custom message after the reply keeps the offer; `planReply` rejects error, aborted, length, tool-use, and empty replies, a plan entry or approval record after the reply, and plan mode turned on after a normal reply; after approval, a model error in the run leaves plan mode off with the tools restored and nothing offered, and a run that never started (no execute message) reopens without plan mode, an offer, or a write; restoring a planning session appends nothing and still blocks edits; a toggle clears the offer and it never returns for that reply; moving to a branch whose reply came from normal mode offers nothing.
- `../` and `$HOME` paths trigger the workspace check.
- Sensitive files trigger approval, for example `.env`, SSH private keys, and `auth.json`.
- `read`, `grep`, `find`, and `ls` ask for sensitive paths, credential directories, and sensitive `grep` globs, and block them without a UI. Workspace reads and skill files outside the workspace stay silent. The tests inspect tool input only and never read the paths.
- Permission modes: a saved mode wins over the env default on startup, resume, and reload; the mode entry is appended with the first prompt only; the command switches and saves, also while an approval dialog is open (that dialog still decides its call); invalid values and a closed gate change nothing; tree navigation keeps the mode; fork and clone carry it only from the matching `previousSessionFile`; Full access skips prompts but plan mode still blocks; a closed or unknown gate never asks.
- Approval policy (`createPolicy`): a table of risk and floor codes that checks every rule and path token (compound commands such as `rm -rf tmp; curl x|sh` and `npm i x && cat ~/.ssh/id_rsa`, force pushes, PowerShell `iex (irm …)`, RunAs, and POSIX targets of `Set-Content`/`Remove-Item`), and the same rules with `path.win32` injected (`C:\x`, `\\server\share`, `..\other`, `~\.ssh`, `$env:USERPROFILE\.ssh`). `shell word rules` covers the shell word parser (reserved words, wrappers and their options, comments, here-docs, line continuations, quoted code re-read with the text-argument exceptions, `cmd /c`), the #71 gap and false-ask rows in Default and Auto, harmless commands that stay silent, the exact list of commands silent now with the codes each drops and the evidence each dropped hit names, every review input that must keep asking, inverse inputs (the same text in a compound command, behind a wrapper or assignment, or run by a text command's own options such as `printf -v` and `rg --hostname-bin`) and every program that runs a string argument with each text-argument rule, all with explicit codes, the `git checkout`/`git switch` table (a checkout argument without a branch option asks), git long-option abbreviations, the #113 rows (`rg --pre`, `--pre-glob`, and `--hostname-bin` with `destructive:option_runs_program`, a privilege program named by them, `git stash drop`/`clear` asking, and the stash, rebase, amend, `branch -D`/`-f`, and `tag -d` rows that stay silent), the `TEXT_OUTSIDE` table (a text command with an outside path keeps the `outside_write` floor), odd and very large input, and plan mode: `PLAN_READS` must run and `PLAN_BLOCKS` must block (every redirect form, including `>|f`, `>&f`, `<>f`, and `{fd}>f`, against descriptor copies such as `2>&1` and `>&-`; file commands anywhere in a command), and plan mode must block every corpus input Default flags as destructive. #117 and #118 add the Windows bash name rows (`WINDOWS_BASH_ADDED` with exact floors, `WINDOWS_BASH_KEEP` for a folded wrapper whose quoted words stay code, and `POSIX_NAMES`, silent on Linux), a plan row for each program in the write table and its read-only forms (`WRITER_BLOCKS` and `WRITER_READS`, part of `PLAN_BLOCKS` and `PLAN_READS`), and the Windows plan rows (`WINDOWS_PLAN_BLOCKS`, `WINDOWS_PLAN_READS`) run through the bridge with `platform: "win32"`; `WRITE_CORES` puts all of them under every prefix in the generated corpus. #119 adds the PowerShell plan rows (`POWERSHELL_PLAN_BLOCKS`, `POWERSHELL_PLAN_READS`, with cmdlets, aliases, `-WhatIf`, Windows programs, pure text, and null sinks) run through the bridge on the PowerShell tool with `platform: "win32"`, every block row also under the PowerShell prefixes (`POWERSHELL_PREFIXES`), and the bash null-sink rows (`NULL_SINK_READS`, `NULL_SINK_BLOCKS`) on both platforms; `windowsCorpus` and `bashCorpus` include them. The tables live in `internal/bridge/testdata/policy-corpus.ts`. `no regression from main` runs the frozen previous policy (`internal/bridge/testdata/policy-<sha>.ts`) and the current one over recorded rows and the generated corpus and fails when a main code is lost without an allowed evidence kind; refresh the oracle only as P-081 describes. `scripts/policy-diff.ts` prints every corpus input whose codes differ between two policy modules, for the PR list; `scripts/policy-diff.test.ts` (run by `scripts/check.sh`) checks it with stand-in policies.
- Auto mode (fake model, no real tokens or sleeps beyond a 5 ms injected timeout): an allow runs the call and appends one `brandy-agent-approval` custom entry; the request options (512 tokens, reasoning headroom, no cache, the judge prompt); the judge input (command or JSON input, risk codes, workspace, OS, last user text without images); floor calls and edit content never reach the model; ask, medium/high allow, malformed replies, error, `length`, empty, thrown, no model, and timeout each ask with their note; a stopped run returns `Cancelled.` without a dialog before, during, and after the check; a command over 2 KB (ASCII and Chinese) asks with `too_long` while exactly 2 KB is judged; a 3 KB ASCII or Chinese user message is cut to 1 KB on a character boundary and marked; a cache hit appends a `cached: true` entry and is not a user grant; mode changes and session start clear AI allows; identical calls share one check; a check finishing after a mode switch runs its call but is not cached; an open dialog survives a switch; Default never calls the model; without a UI only AI allows run. Strict reply parsing and `capUtf8` have their own tables.
- Generated titles, with a fake `ctx.modelRegistry.streamSimple` whose result the test resolves: one call and one `setSessionName` after the first settled run, without blocking the handler; call options for plain and reasoning models; only the first user text and the final assistant text are sent, capped at 1,500 code points; one attempt also after a failure; an aborted run or one without both texts waits for the next; resumed, reloaded, forked, named (also cleared), and switched-off sessions are never titled; a rename or shutdown during the call aborts it and nothing is written, also when a name appears without an event; every failure kind is silent; the `cleanTitle` table; `callModelOnce` timeout and caller abort, also when the provider ignores the signal.

The bridge runs in the pi process. Tests must use a fake `pi` object. Do not load real pi.

## Go tests

Run by package:

```sh
go test ./internal/...
```

Coverage:

- `app`: the guard gate table (`GuardGate`: disabled, detected, forced; the mode never closes it), permission policy validation and `autoTitle` in `SetPreferences`, project path normalization, recent project deduplication, and pi resolution (switching to an incompatible or missing pi refuses new sessions and sign-in without a fallback, running sessions keep working, stale probes do not apply, launches wait for the first check).
- `auth`: pty input, output, and exit; with a fake terminal, the Windows and Unix close and drain orders, Cancel and shutdown (close before kill, the kill fallback, no output after the exit event, `finish(true)` after close and before the exit event even when the drain times out, `finish(false)` on a normal exit, a failed `finish` in the exit report), the job sweep against a fake job (the child of a process that exits on its own before it is ended, a reused id, GUI and exited processes costing no pass, the pass limit, a process that does not end, an open failure reported only for a process still in the job), the Windows environment block, the login slot reserved before a start, and `Supported` with and without ConPTY.
- `files`: file ranking and symlink boundaries; an untrusted repository is walked without starting git (a git first on `PATH` logs any call), and the list cache is keyed by whether git listed it.
- `gitx`: status parsing (including worktree renames), rename stats, diff, revert bound to one literal file and refused for untracked/added/renamed paths, subdirectory workspaces, bounded untracked reads (symlink out of the repository, `/dev/zero`, FIFO), worktree lifecycle, dirty worktree removal, no git in untrusted repositories or outside a repository, the hardening flags and environment of every command, the argv recorder, and the single git entry point.
- `atomicfile`: replace and create, the original kept and no temp file left on failure, exact mode under any umask, symlink policy, lock exclusion, stale lock takeover, lock timeout, and on Windows a lock that is still being removed (waited for; a refusal that outlasts the wait returns the access error, not `ErrLocked`).
- `mcp`: merge, override, add, enable, remove, unknown field preservation, duplicate name rejection, concurrent edits, the project lock on the checked target, and a private personal file.
- `piconf`: pi settings and provider reads, key redaction, atomic writes, unknown field preservation, skill discovery, corrupt-file write refusal, model list from the resolved pi, kept `settings.json` mode (also through a link), and concurrent provider saves. `models_edit_test.go` covers the edit rules with fixtures in `testdata/models-edit`: an unchanged save of a file with every field pi accepts is byte-identical and does not replace the file (inode and mtime), golden in-place thinking-level edits (also CRLF), renames (fields kept, a new model under the old id, a swap, a rename plus an edit), the stale-entry refusal, and the validation table; `go test ./internal/piconf -update` rewrites the goldens. `ListModels` runs only against `httptest` servers: both API shapes, Anthropic paging and its page, size, and ID bounds, pi's `$NAME` rules (`configvalue_test.go`), a `!command` that must not run, the stored key and headers bound to the stored origin (other host, port, scheme, subdomain, trailing dot), user info, same-origin and refused redirects, pi's proxy choice (the mixed-case table and a recording proxy), TLS through `NODE_EXTRA_CA_CERTS`, timeout, cancellation, and every HTTP problem. `listparams_test.go` covers the declared-parameter table (OpenAI, OpenRouter with `top_provider` and a `null` output, Groq, vLLM, Anthropic `capabilities`, capability lists, strings, booleans, negatives, fractions, exponents, huge and long numbers, precedence, wrong shapes) and that an issue value echoing the key is dropped. `TestListModelsNeverRevealsSecrets` runs every outcome against a server that echoes the key and headers in its body, `WWW-Authenticate`, and a redirect `Location`, and checks that no secret, escaped form, user info, or query reaches the result, the error, or the log.
- `piinfo`: version parsing, supported range, path discovery, and a version probe that returns while a background child holds its output.
- `sessions`: active branch, nested subagent exclusion, search, summary cache refresh.
- `settings`: `autoTitle` loads as on from a file older than version 6 and keeps a saved value from version 6, a stored `ask` policy loads as `smart`, defaults, damaged file backup (at startup and while running; a refused change or failed write leaves the damaged file in place), unreadable file refusal and recovery, two stores on one file, concurrent saves, migration, validation, snapshot isolation.
- `trust`: resource detection, ancestor `.agents/skills`, user global skill exclusion, pi trust record, `GitAllowed` for folders without resources, pi ancestors, and changed resources, unchanged pi-resource fields for folders without resources, and worktree trust inheritance.
- `workspace`: repository discovery without git (`.git` directory and file, `commondir`, bare, nested, decoy and invalid levels, HEAD forms, non-searchable `objects`), checked against repositories git creates.
- `agent`: the bridge environment (`BRANDY_AGENT_GUARD` gate, `BRANDY_AGENT_PERMISSION_MODE` from the request or the settings default, and `BRANDY_AGENT_AUTO_TITLE` from the setting), a mode refused for a resumed session or an unknown value, delta coalescing (the tests end the flush window with their own tick channel, not a 16 ms ticker), record read limit, process I/O (response and diagnostics before exit, exit with a descendant holding the pipes, a stalled write killed at its command deadline, a cancelled write that keeps the slot and is killed at its deadline while a queued write ends at its own (`TestStalledWriteClosesSessionAtItsDeadline`, `TestQueuedWriteHonorsItsOwnDeadline`), a command deadline that starts only after the frame is encoded, in `process` and through `Manager` (`TestCommandDeadlineStartsAfterEncoding`, `TestManagerCommandDeadlineStartsAfterEncoding`), a write broken by the stall kill that reports the stall (`TestStallKillReportsStallToWriter`), a stderr flood with an over-long line that must not stall pi, and a mid-stream crash whose last text arrives before `exited`), one ordered event path (pending deltas flushed before a status or extension UI event), and the session lifecycle through `Manager`: a pi that never answers `get_state`, a call deadline followed by a late response with a stale id, a hung pi that ignores stdin EOF and is killed after the close grace period, an exit while a call is pending, malformed records and responses, an oversized record, reopening a session file after an exit and after a close, aborting a start (cancel, `Close`, `CloseByFile`, shutdown), cancelling a pending call, cancelling a call mid-write without killing pi (`TestCancelMidWriteKeepsPiRunning`: pi gets whole frames in order and runs on past the cancelled frame's deadline), aborting and closing while streaming, and shutdown with sessions in every phase. Each lifecycle test ends by checking that the process was reaped, both readers returned, the exit callback ran, and no write goroutine still holds the write slot.
- `main` (`menu_test.go`): the menu bar in English and Chinese on darwin, Linux, and Windows has the same structure, roles, accelerators, and commands; every brandy label is translated through `menuZh` and the table has no unused entry; Help is `RoleHelp` on macOS and a label elsewhere; accelerators match a golden list; and the Chinese matches the `zh` object of `frontend/src/lib/i18n.ts` for the same commands (each page key present exactly once).

Go tests that start processes fall into three classes, kept apart:

- Cross-compile: the `cross-build` CI job builds six targets with `CGO_ENABLED=0` and runs nothing.
- Fixture execution: Go tests in which the test binary plays pi or the login shell. They run under `-race` on Linux (gate and CI) and macOS (CI). On Windows, CI runs the whole module under `-race` (see [Windows skips](#windows-skips)).
- Real pi: the integration tests below. They need `BRANDY_AGENT_INTEGRATION=1`. CI runs them in the `frontend` job through `scripts/test-real-pi.sh`.

The `agent` and `app` tests share one fake pi, `internal/pitest` (imported only by tests). `pitest.RunChild` in `TestMain` re-runs the test binary as pi, and a JSON script in `BRANDY_AGENT_TEST_PI_SCRIPT` says, per session, start, or executable path, what to answer, emit, write to stderr, or record, which version to print for `--version`, and when to exit. The `app` tests copy the test binary to one path per fake installation (`pi.exe` on Windows) and give each path its own version and launch log. No Go test uses a shell script as pi, so both packages build and run on Windows. The child inherits `GORACE=halt_on_error=1`, so a race in it makes the child exit with code 66.

The `shellpath`, `auth`, `piinfo`, `agent`, and `app` process tests re-run their Go test binaries as login shell or pi fixtures. They exercise real process starts without relying on the host's login scripts or pi installation. For the model list, version, and login shell probes on macOS and Linux, the fixture passes the actual stdout descriptor to a separate process. On Windows the fake pi starts that process itself, which inherits pi's output handle, and both report to the test over a loopback listener; the login shell probe does nothing there. The test checks the probe result before releasing and reaping that process. The PTY test waits for output and exit events and includes cleanup while the child is waiting for input. On Windows it also runs through a `pi.cmd` wrapper in a directory whose name contains a space, and a process-tree test checks that a GUI stand-in for the browser (a copy of the test binary marked GUI subsystem) survives a normal exit, Cancel, and shutdown. A console helper started without a console survives a normal exit. By the time Cancel or shutdown reports the exit, every console process of the login has ended: a console-attached child and a login process that both ignore the close event, the console helper without a console, and a late child created suspended and resumed only when the fixture's close event arrives. The late child may run or fail to start; the test logs which. Another test makes the image check fail and expects the sweep to end even the GUI stand-in (P-090).

Git tests need `git` on the machine. They skip when Git is missing.

Fixtures do not assume a host layout. Workspaces reach brandy with symbolic links resolved, so the `trust`, `mcp`, and `piconf` tests call `ostest.UseCanonicalTempDir` in `TestMain`: `t.TempDir` then returns canonical paths (not `/var` on macOS, not 8.3 short names such as `RUNNER~1` on Windows). `ostest.SetHome` sets `HOME` and, on Windows, `USERPROFILE`, which `os.UserHomeDir` reads there. `ostest.JSONPath` quotes a path written into a JSON fixture, since Windows paths hold backslashes. In `agent`, a pi working directory comes from `workDir`, which stops the manager's sessions before the directory is removed: Windows cannot remove the working directory of a running process. The `gitx` integration tests use `isolatedGit`, so Git for Windows' system `core.autocrlf` does not rewrite their files.

`internal/permtest` takes access away for the rest of a test: `DenyRead` makes a file unreadable, `DenyWrite` stops new entries in a directory. On Unix it changes the mode bits and skips under root; on Windows it adds a deny entry for the current user to the access control list, which also binds an administrator such as the CI runner, and turns off the process's backup privilege meanwhile (P-101). Either way it fails the test when the access still works, and restores the original bits or list in cleanup. `internal/gittest.OnPath` puts a fake git first on `PATH` for the `files` and `gitx` trust tests: a copy of the test binary named `git` (`git.exe` on Windows, where a shell script named `git` is never found) that logs its arguments and then fails or calls the real git. brandy looks git up on `PATH` for every command, so the fake sees every call.

### Windows skips

The `windows-go` CI job runs `go vet` and `go test -race` over the whole module on Windows. `scripts/go-test-report.ts` reads the `go test -json` output, prints diagnostics from failed builds and tests, and compares the skipped tests with `scripts/go-skips-windows.txt` in both directions: a skip that is not listed fails the job, and so does a listed test that runs. It compares only when every package reported a result; a build failure, panic, or timeout fails the job on its own. The list gives a reason for each entry. The categories:

- POSIX permission bits and umask (Windows uses ACLs).
- Filesystem FIFOs and `/dev/zero`; these tests are in build-tagged files that Windows never compiles, listed in a separate section whose files must exist.
- Login shell `PATH` resolution, which does nothing on Windows.
- The directory search bit, which Windows does not have.
- Real pi tests, which CI runs only in the Linux `frontend` job (`scripts/test-real-pi.sh`), and real session tests.

Add a skip on Windows only with an entry and a reason; remove the entry when the test runs.

The Git trust and hardening tests set `HOME` to a temporary directory, `GIT_CONFIG_GLOBAL` to the null device, and `GIT_CONFIG_NOSYSTEM=1`, never run in parallel, and write marker files under `t.TempDir()`. The armed fixture (`internal/gitx/fixture_test.go`) sets `core.fsmonitor`, a `diff=evil` textconv, a `filter=evil` clean filter, and `post-checkout`, `post-index-change`, and `reference-transaction` hooks that each touch a marker. Each hardening test first runs plain git and requires its markers to appear, which proves the fixture is armed, then runs brandy's command and requires them to stay absent. Git runs the hooks and configured commands with a POSIX shell, on Windows the `sh` of Git for Windows, so the fixture runs there too; marker paths are written with forward slashes. `TestRunArgv` also records the arguments and environment of every command through the swappable `command` function. `TestPartialCloneSkipsLazyFetch` arms a blobless clone whose `core.sshCommand` touches a marker: plain `diff --numstat`, `diff`, and `restore` run it through a lazy fetch, brandy's do not. `TestFindGitRepoMatchesGit` compares `FindGitRepo` with `git rev-parse --absolute-git-dir` on layouts where trimming and the `.git` file size limit matter. `TestOnlyRunGoStartsGit` parses the module's non-test Go files and fails on a direct git start outside `internal/gitx/run.go`, including a program given as a git path or a string constant declared in the same package, an `exec.Cmd{Path}` literal, a dot import of `os/exec`, and an `exec` function used other than in a direct call. It checks source only and does not resolve constants from other packages.

## Real pi tests

The real pi tests are brandy's contract with pi's RPC protocol and extension API. `bun run test:real-pi` (`scripts/test-real-pi.sh`) runs them against two pinned pi versions:

- `scripts/pi-contract/min` pins `piinfo.Min`, the oldest supported pi. `TestPinnedContractVersions` (`internal/piinfo`) fails when the two differ, so the supported floor is always a tested version.
- `scripts/pi-contract/latest` pins the newest tested pi 1.x.

Each directory has its own `bun.lock` and is outside the root lockfile. The script installs it with `bun install --frozen-lockfile --ignore-scripts`, gives pi a temporary `HOME` and `PI_CODING_AGENT_DIR` (the user's pi, settings, and sign-ins are never touched), and runs `go test -count=1 -v -run 'RealPi|RealCompanion' ./internal/agent` with `BRANDY_AGENT_INTEGRATION=1` and `BRANDY_AGENT_PI` set to the installed `cli.js`. Every test that `go test -list` selects must show `--- PASS`; a `--- SKIP`, an empty list, or a test that did not pass fails the script. The tests need Node 22.19 or later and no keys: model calls go to a local fake server. The run takes about 28 seconds in CI.

The pinned pi versions bring pi's own exact dependency pins. `cross-spawn` 7.0.6 and `minimatch` 11.0.3 have advisories (GHSA-ghv9-86vm-4v8m, GHSA-cf2h-pxjq-68xw, GHSA-c859-jr93-m5j4, GHSA-hqmv-qgp3-jx75). They are acknowledged in `scripts/audit-allow.txt` with tracking issue [#145](https://github.com/xcongcc/brandy-agent/issues/145) rather than overridden, so the tests run pi exactly as users install it; the packages run only in Linux CI and are not shipped. The allowlist matches by advisory ID across all three lockfiles, so the same advisory in a shipped dependency would also pass: #145 tracks removing the entries.

Static guards keep the tables in step with the code. They are ordinary Go tests and run in the gate:

- `rpcCommands` (`internal/agent/contract_test.go`) lists every RPC command type Go sends and the real pi test that sends it. `TestRPCCommandsAreContractTested` parses the package's non-test Go files and fails on a `map[string]any` literal with a key or a `"type"` value that is not a string literal, on `"type"` set by index (`command["type"] = x`), on a type without a row, and on a row the code no longer sends. `TestRPCCommandRowsNameContractTests` fails when a row names a function that does not exist or that the script does not run. At the end of each real pi test, every row that names it must have been sent, and every command must succeed. The only exception is listed with its exact text in `refusals`: `compact` may answer `Nothing to compact (session too small)`.
- `bridgeEvents` (`internal/bridge/events_test.go`) maps each of the nine events the bridge subscribes to with `pi.on` to the real pi test that proves pi delivers it. `TestBridgeEventsMatchSource` fails on an event in `bridge.ts` without a row, a row the bridge no longer uses, and a `pi.on` whose event name is not a string literal. `TestBridgeEventRowsAreProved` fails when a row's test is missing from `internal/agent`, is not run by `scripts/test-real-pi.sh`, or never calls `eventFired` with the event's name. pi accepts an unknown event name silently, so the proof is a count: with `BRANDY_AGENT_TEST_EVENTS=1`, which Go sets only through the unexported `Manager.eventCounts` hook, the bridge reports how often each handler ran in the status `brandy-agent:bridge-events`, and `watchBridgeEvents` / `eventFired` (`internal/agent/contract_test.go`) wait for a count. `session_shutdown` runs after Go stops reading pi's output, so the bridge also appends the counts as a `brandy-agent:bridge-events` session entry, and the test reads it from the session file after Close (on pi 1.6.0 and 1.6.1 that entry reaches the file).

Start and inspect real pi:

```sh
BRANDY_AGENT_INTEGRATION=1 go test ./internal/agent -run TestStartAndInspectRealPi
```

The test starts a real pi process under a temporary pi profile and sends every command that needs no model run: state, commands, stats, tree, entries, models, thinking levels, setting the thinking level, auto compaction, and the name, clearing the queue, abort, and abort retry. It sends no prompt and uses no model call.

`TestPermissionModeSurvivesRestartWithRealPi` loads the bundled bridge into a session file that already holds a user message, switches it to Full access with the bridge command, restarts it, and clones and forks it; each step must report `allow` although the default is Default. Commands need no model call.

`TestAutoTitleRealPi` points a temporary pi profile at a local fake OpenAI-compatible server (`models.json` and `settings.json` defaults), so it spends no tokens. A new session gets the server's title after its first reply and keeps it after a restart, which asks for no further title; a session renamed before its first message sends no title request. Every prompt must answer with the `started` disposition, stream text deltas that the coalescer decodes, end its messages with `message_end.message`, and settle with a boolean `agent_settled.aborted`. The renamed session also switches the model with `set_model`, checks that the raw `get_state` data has every field `SessionState` reads, exports the chat to HTML (which must contain `<html`), and asks for a compaction. Point `BRANDY_AGENT_PI` at the pi to test.

`TestAutoApprovalRealPi` uses the same kind of fake server, which also answers with a tool call and with the AI check's reply. In an Auto session, `ls /etc` is flagged, judged once, runs without a dialog, and leaves a `brandy-agent-approval` entry for `call_1`; `sudo ls` asks with the floor code `privilege` and no AI check request, and Deny records no approval.

Read a real session:

```sh
BRANDY_AGENT_SESSION_FILE=/path/to/session.jsonl go test ./internal/sessions -run TestReadRealSession -v
BRANDY_AGENT_WORKSPACE=/path/to/project go test ./internal/sessions -run TestListRealWorkspace -v
```

These tests only read files. They do not change sessions.

## Manual QA

Use real pi and a real project. Check:

- Install and first start.
- pi path detection and version warning.
- Independent profile: use a temporary home with synthetic settings, credentials, and sessions in separate old profiles. Verify that the app starts with defaults, creates only the new profile, reports the new paths in Diagnostics and Pi configuration, and leaves the old files unchanged. New sessions must appear only under `~/.brandy-agent/sessions/`.
- Damaged settings (temporary home): truncate `~/.brandy-agent/settings.json` and start brandy. A persistent "Settings file was damaged" notice names `settings.json.corrupt-<time>`, whose bytes equal the damaged file, and Settings → Diagnostics lists the backup. Then `chmod 000` the file and restart: "Settings could not be read" appears, the file is unchanged after a save attempt, and after `chmod 600` the next save succeeds. In the browser preview, `?settings=damaged` or `?settings=unreadable` (add `&lang=zh` for Chinese) shows the same notices from mock data.
- New, resume, rename, fork, clone, and session tree.
- Generated titles with a real provider: an English and a Chinese chat under both interface languages get a short title in the conversation's language in the sidebar, top bar, and palette; a rename during the first reply wins; a fork keeps the source title; a bad key leaves the first message and shows no toast; with Settings → Sessions off, a new chat keeps its first message.
- Companions: create from the sidebar, edit from both the sidebar and chat header, compare expanded and compact views, and start a chat without sending a message. Set an avatar and check it in live and closed chat rows. Resume the chat from project history, then verify that deleting the companion leaves the chat in the list without the avatar and moves its file to the Trash. Write a companion file by hand in `~/.brandy-agent/agent/agents` and in a project's `.brandy-agent/agents`, refocus the window, and check that it appears (the project one only after trusting the project) and that a broken file is listed with its reason. Edit a file with comments and CRLF line endings from brandy and check that only the name, description, and body lines changed. With a temporary home holding a version 7 `settings.json` with companions, start brandy and check one file per companion and their old chats' avatars and prompts; make `agent/agents` read-only first to see the Retry state. In the browser preview, `?companions=migration-failed` and `?companions=index-damaged` show those states from mock data.
- Composer: while a send is pending, try to send again. Verify that only one message is submitted and the draft and attachments remain until pi acknowledges it.
- Streaming text, thinking blocks, code blocks, Mermaid, math, and images.
- Tool cards: shell, read, edit, write, grep, find, ls, todo, subagent.
- Approvals: allow once, allow for session, deny.
- Keyboard and screen reader (`bun run dev`, VoiceOver on macOS; NVDA on Windows and Orca on Linux when available). Keyboard only:
  - Idle, focus nowhere: an approval arrives; it is announced ("Approval needed: Allow bash?") and focus is on the request, not on an option. Enter or Space alone answers nothing; Tab reaches the options.
  - While typing in the composer: an approval arrives; it is announced and the composer keeps focus and every keystroke.
  - Chained approvals: answer one; focus moves to the next queued request or the composer. Without typing, let the run ask again: focus moves to the new request. Type in the composer first and focus stays there.
  - Esc in the dock: focus moves to the composer, the request stays, and the run keeps going.
  - Plan card: Approve and start, and Exit plan mode, move focus to the composer; "Plan ready" is announced once.
  - Run end: "Response finished" is announced once per run in the open chat; opening or switching chats announces nothing.
  - ⌘K, ⌘⇧M, and Rename from the composer: Esc returns focus to the composer. Fork from here moves focus to the composer.
  - Overlay sidebar (narrow window): opening it focuses the open chat; ⌘B or clicking the scrim returns focus to the sidebar button; choosing a chat moves focus to the composer. The same for the right panel sheet and its selected tab.
  - Sidebar tree: the screen reader reads a tree named "Projects and chats", each item by its title with its level, expanded state, and the open chat as current. Arrows, Home, End, Enter, and Delete work as in the shortcuts guide; Tab leaves the tree in one press.
  - Right panel: the tabs are read as tabs with their selected state; arrows move, Enter shows the tab, and the panel is read with the tab's name.
  - ⌘K: the field is read as a combobox, each arrow press reads the highlighted option, the result count is read after typing pauses, and one Esc closes the palette.
  - Transcript: heading navigation (VO+⌘H, NVDA H) moves between messages and reads "You, <time>" or "pi, <time>". Tab reaches the "Messages" region, which shows a ring; the arrows, Page Up, Page Down, Home, and End scroll it. Copy reads "Copy message" or "Copy reply". A tool card reads its status (a failed call reads "Failed") and expanded or collapsed, and Enter toggles it; a card with nothing to expand is not a tab stop. Tab to a Copy button, scroll the list away with the wheel, then press Tab: focus continues from that message, not from the top of the page.
- Auto mode (real provider): choose Auto in the chip menu (no confirmation) and in Settings. Ask for `bun install` or a similar flagged command that fits the request: it runs with an Auto-approved badge whose tooltip shows the reason and model; reload the session and the badge is still there. Ask for `sudo ls`: the dialog says Auto always asks before elevated privileges and no model request is made. Ask for an unrelated flagged command (for example deleting a folder outside the project): the dialog shows the AI check's risk and reason. Stop a run while a check is pending: no dialog appears. Sign out or use a broken API key: flagged calls ask with "AI check unavailable". Check the dialog and badge in English and Chinese.
- Permission modes: switch a session to Full access (confirm; Cancel keeps Default), run a flagged command such as `rm -rf build` without a dialog, then turn plan mode on and check that edits are still blocked. Restart brandy and reopen the session: it is still Full access. Fork and clone it: both stay Full access. Change the default in Settings (Full access asks for confirmation): a new session starts with the new default and the old session keeps its mode. With a dialog open, switch to Full access: the open dialog still decides its call, and the next call runs without asking. Clear Use brandy approvals and open a session: the chip is a crossed-out shield whose tooltip reads Approvals off, and it cannot open. Start a new chat in Full access: the chip shows Full access while the session starts.
- Plan mode: read-only tools and change blocking.
- Project trust: deny, allow, restart session.
- Changes panel: diff, copy patch, revert, file preview. Open a revert confirmation, then switch projects from the menu: the confirmation closes, nothing is reverted, and the panel shows only the new project's rows with the same tab selected. In a project with more than 300 files, search for a file the Files list does not show and open it. Reveal from the diff dialog and from the file preview: the system file manager opens with the file selected.
- Pi configuration tab: current defaults, providers, skills, extensions, packages, MCP, and pi file paths. Edits write pi's files; stored keys stay hidden. The launch dialog still confirms a changed configuration.
- Fetch models: in `bun run dev:web`, base URLs containing `slow`, `fail`, and `empty`, the `anthropic-messages` API, and an unsupported API reach every state from mock data. In `bun run dev`, point a provider at a local mock server under `/var/tmp` that serves `/v1/models` in both shapes (never a real key): pick, search, and unpick IDs, change the base URL during a fetch, edit an existing provider with a stored key and a changed host, serve declared `context_length`, `max_completion_tokens`, and `supported_parameters` on some models and an invalid value on one, use Add all, then save and check `models.json` (declared values written, undeclared ones absent) and that the default model is unchanged. Check light and dark, Chinese, and keyboard only.
- Thinking levels: in `bun run dev:web`, the Magpie provider's first model has a map with a hidden off level, a custom high value, xhigh on, and sampling parameters; the second has Reasoning off. In `bun run dev` with a real pi under a throwaway `PI_CODING_AGENT_DIR` in `/var/tmp`, save a map and check that pi's model picker offers exactly the summary's levels; open a provider and save without an edit and check that `models.json` is unchanged; edit the provider in `models.json` by hand while the form is open and check that Save is refused. Check light and dark, Chinese, and keyboard only.
- Chats: single delete from the row and multi-select bulk delete; both move files to Trash.
- MCP: add, enable, remove, reload session.
- Worktrees: create, open, remove, dirty worktree second confirmation.
- Extension dialogs, statuses, and widgets.
- Interface language: with a fresh profile (move `~/.brandy-agent/settings.json` away), an OS whose first supported language is Chinese opens with the splash and app in Chinese and no English frame (record a slow screen capture); English or French first (with no Chinese after it) opens in English. Restart keeps it. Choose English on a Chinese OS and restart: still English; choose System: follows the OS again. Linux: `LANGUAGE=zh_TW:zh LANG=zh_TW.UTF-8` gives Chinese and `LANG=C` gives English. Windows display language 中文(繁體) and macOS with Traditional Chinese first give Simplified Chinese. With System selected, change the OS language (Chinese to English, then back), launch once and check the page and the updater follow the new language; note that on macOS the context menus, spellcheck, and file dialogs may still use the old one on this first launch; launch a second time and check everything is in the new language. Check for updates: the updater window is in the app's language. In Chinese, check the composer's context menu and spellcheck on each OS.
- Menu bar language (`bun run dev`, each OS, both languages): the terminal no longer logs `mygo: the app is written in zh-Hans, but MyGo's own strings are in English there…`. Switch English ↔ 中文 in Settings with the app open: without a restart every menu title and item changes (File, View, Session, Help, and the Edit, Window, Quit, Reload, zoom, and full-screen roles, and Check for Updates… / 检查更新…), and New Chat, Command Palette, Toggle Changes, Export as HTML…, and Pi Documentation still work from the menu. After the switch, Cmd/Ctrl+K, +B, +Shift+G, +F, +N, and +W still work and the menu shows the same shortcuts in both languages. `go tool mygo dev -lang zh-Hans` shows the menu in Chinese without touching the setting (the page may follow the saved setting).
  - macOS: the app menu reads brandy / 关于brandy / 隐藏brandy / 退出brandy; Help (帮助) has the search field in both languages; the Window menu still lists open windows after a live switch. After a restart in Chinese, Edit shows 开始听写… / 表情与符号, the Services submenu is Chinese, and the WebKit context menu in the composer is Chinese. If these stay English in a bundle that has the keys (`plutil -p <app>/Contents/Info.plist | grep -A3 CFBundleLocalizations`), report it: the bundle then needs `zh-Hans.lproj`. `bun run dev` uses a `.dev` bundle identifier with its own defaults; also check a packaged `go tool mygo build`.
  - Windows: press Alt or F10 to open the menu popup (the title bar is hidden). Labels are Chinese, File ends with 退出, dark and light themes render, and the Open Project… folder dialog shows Chinese buttons.
  - Linux: Alt or F10 shows the auto-hidden bar with Chinese labels. Under System, `LANGUAGE=zh_TW:zh LANG=zh_TW.UTF-8` gives a Chinese menu and `LANG=C` an English one.
- Settings: theme mode, all four palettes, language, font size, send key, notifications. Appearance and Notifications are separate sections; there is no standalone Providers page.
- Sidebar tree: expand and collapse projects, verify single-line chat rows, search project names and chat titles, and bulk-select chats from the Projects header.
- Provider sign-in: the provider list loads from pi, is searchable, and defaults to anthropic until you select another provider.
- Settings comboboxes: the provider and model fields select the current label when opened, filter as you type, accept keyboard selection, and have no blank area when options exist. The custom provider API field (Pi configuration → add or edit a provider) shows all nine API names from the trigger or Down even with a value set, filters as you type, keeps a custom value, closes the list on the first Escape and the dialog on the second, and ignores the Enter that confirms a Chinese IME candidate.
- Skills: search filters the list, skills.sh opens, and Add skill path is above the list. Extension paths and packages use forms above their lists. MCP servers link to pi's documentation.
- Context badge: the percentage uses 10 px text and changes surface, border, and text color on hover.
- Refresh icons spin while the request runs. Icon-only buttons show a tooltip.
- Quit guard: with a run in progress, closing the last window and the Quit menu (Cmd+Q) each show one prompt. Cancel keeps the window, its state, and the run; Quit and Stop stops pi.
- Update check and Gatekeeper flow.

Platform checks:

- macOS arm64 is the main validated platform.
- Windows and Linux builds need runtime checks on real machines. Windows in-app sign-in: account and `--api-key` sign-in through a real `pi.cmd`, Cancel with no `node`/`cmd` process left in Task Manager, a browser opened by account sign-in stays open after finishing and after Cancel, the model list refreshes, and the terminal method in cmd and PowerShell still works. Record the Windows builds tested.

## Browser checks

For frontend-only changes, use browser mode:

```sh
bun run dev:web
```

Query parameters change the mock: `?platform=windows` or `?platform=linux` previews that build (default macOS; with `windows` the project list adds a drive path, a UNC path, and a drive root to check project names), `?ui=N` starts at interface size N (11 to 22), and `?lang=zh` shows the Chinese UI.

Check:

1. Text and input in Settings.
2. Code font size affects Markdown code blocks, diff, tool output, and previews.
3. Dialogs stay inside the window after interface scaling.
4. With Send on Enter off, Enter adds a line and `⌘Enter` sends (`Ctrl+Enter` with `?platform=windows`). The composer hint, the extension input dock, Settings, the top bar, and the command palette show `Ctrl` on Windows and Linux and `⌘` on macOS.
5. Dark and light modes for each palette.
6. Body text and labels keep the 4.5:1 contrast floor. Press Tab through the sidebar, top bar, transcript actions, a Thinking row, the extension status rail (each status shows its source and full text in a tooltip), composer (including the context button), right panel header, and a dialog with Button, Checkbox, TextInput, Select, Combobox, and Autocomplete controls (Settings, Pi configuration). Every focused control, including tooltip and popover triggers, shows a solid 2 px ring that is not clipped; Copy, Fork, and Revert become visible when focused. Press F6 while a toast shows, then Tab: the toast shows the same ring. Check the ring in light and dark mode for every palette. A mouse click on a button shows no ring; a click in a text field shows the ring and the brand border.
7. At an App root width (window width × 14 / UI size) of 900 px and below, the sidebar overlays with a scrim and closes after a selection; at 1100 px and below, the right panel becomes a sheet. With the changed-file, plan, and subagent counts all showing, once with single digits (6, 2/5, 3) and once with two digits (12, 10/15, 12), the right panel header fits without horizontal scrolling and Refresh and Close stay fully visible: in English at the default 360 px, in the 380 px sheet, and at the 280 px design floor (set `--right-width: 280px` on the root element in a window wider than 1100 px). Inactive labels collapse only when the full row does not fit; in Chinese with only the changed-file count, all labels show at 360 px. At the 280 px floor with two-digit counts, the active tab's label can shrink to nothing; check only that nothing overflows and Refresh and Close are reachable (the shipped app's panel is never narrower than 360 px). Tab through the header and check that each focus ring is fully visible.
8. Chinese interface has no obvious English leftovers.
   Settings → Sessions shows the Generate session titles switch in both languages; with it on, a new chat's first mock reply replaces the first message with a canned title.
9. Top bar widths, in Chrome and in WebKit (Playwright): windows of 960, 1000, and 1280 px with the sidebar open, and 344 px, each at UI 11, 12, 14, 16, and 22, in English and Chinese, with each state label (Ready, Working, Needs input, Sleeping, Error) and an active companion, once with `?platform=windows` for the wider `Ctrl+K` hint. Record the header's `clientWidth` and stage (`data-topbar-stage`). Down to the 344 px design floor, nothing overflows the header, the Commands and right panel buttons are hit-testable at their centers, and with the title emptied the right group leaves at least 16 px. In WebKit, multiply `getBoundingClientRect` coordinates by the zoom before `elementFromPoint` (P-076).
10. Layout by interface size, in Chrome and in WebKit (Playwright), with `?ui=N`: a 960 px window at UI 11, 14, 16, and 22 and a 1280 px window at UI 18 and 22, each on load and with the right panel open; windows of 900, 901, 1100, and 1101 px at UI 14; and 344 px at UI 14. Record the root's `clientWidth` and `data-layout-stage`, the transcript `<section>` width, the header and composer stages, whether each panel is static or an overlay with a scrim, and horizontal overflow. Expect stage 0 above 1100 px, 1 above 900 px, and 2 otherwise; a transcript of more than 620 px with only the sidebar docked and more than 460 px with both docked; and no overflow. A 960 px window at `?ui=22` starts with the sidebar hidden and no scrim; opening it overlays the transcript, and choosing a chat closes it. Changing the interface size in Settings without resizing the window moves the stage. The composer hides its send hint below 784 px in Full access and below 711 px in Default; check both edges at ±1 px. The Default and Auto chips are shields without text at every width, with the mode name in their tooltip and `aria-label`. Below 580 px the composer hides the thinking level and shows the Plan icon and the Full access shield without text; check that you can enter and leave Plan mode and switch between Default, Auto, and Full access at this width. With both panels open, shrink to stage 2 and verify that only the right overlay is visible; widening restores both open panels. Shrink again, once by resizing and once through the interface size in Settings, and close the right overlay by clicking outside it and by `Ctrl+Shift+G`: the sidebar stays hidden with no scrim; opening it shows it, and widening docks it.

11. Error fallbacks: `?crash=<region>` (development preview only) makes a region throw while it renders. Regions are `root`, `message`, `tool`, `markdown`, `settings` (open Settings), `approval` (open the approval dock preview), and `right-panel`; `message` and `tool` crash only the first item. Check each fallback, that siblings keep rendering, Try again (it disarms the probe), and Copy details: the copied text has the "Recent interface errors" section with the region and no path or URL. Repeat with `?lang=zh`. `scripts/check-crash-probe.sh` (run by `scripts/check.sh`, the CI frontend job, and `scripts/release.sh web` and `build`) fails if the probe's marker reaches the production build.
12. Tool output height, in Chrome and in WebKit (Playwright): with `?ui=11`, `?ui=14`, and `?ui=22`, and once in a short window (about 600 px tall), expand a tool card with long output (in the mock, the `bun add` card) and click Show all. The output's height is at most 70% of the transcript scroller's `clientHeight` (and at least 12rem), it scrolls inside the card, and the card header stays visible unless the 12rem floor applies (UI 22 in a 600 px window in Chrome). Docking and undocking the right panel and changing the interface size in Settings while expanded move the cap with the transcript. While a run streams with an unchanged window, `--transcript-height` on the scroller is not rewritten.

Browser mode uses mock data. It does not replace a real pi test.

## Browser smoke

`frontend/e2e/smoke.spec.ts` drives the `dev:web` mock page with Playwright in the system Google Chrome (`channel: "chrome"`; Playwright downloads no browser). Config: `frontend/e2e/playwright.config.ts`.

```sh
bun run test:smoke
```

- Needs Google Chrome installed the usual way. If Playwright suggests `npx playwright install chrome`, ignore it and install Chrome normally.
- Starts its own Vite server on port 5179 and stops it afterwards. A `dev:web` on 5173 does not interfere; if 5179 is taken, the run fails (`strictPort`) instead of testing another server.
- Pages open at `/?platform=linux&lang=en`, so shortcuts use `Ctrl` and the interface starts in English. Locators use roles and the English source strings.
- Any console error or uncaught page error fails the test; warnings do not.
- The accessibility test runs axe on the start page with the tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22a`, and `wcag22aa`, and expects no violations.
- On failure, `test-results/<test>/` holds `trace.zip` (`bunx playwright show-trace <path>`) and a screenshot. In CI the `browser-smoke-results` artifact holds the same files.

It uses mock data: it does not replace `bun run dev`, a real pi test, or the manual WebKit checks (the packaged app runs in WKWebView or WebKitGTK, not Chrome).

Flake policy: no retries, locally or in CI. A smoke failure on a pull request is a real failure. If the test itself is wrong (locator, ordering), fix it in that pull request or a follow-up before merging other work; do not add retries, fixed waits, `test.skip`, or `test.fixme`. Waits are web-first assertions on the page's own state, never sleeps. Record the cause of a fixed flake in [pitfalls](pitfalls.md).

## Record verification

Record the version, commit, operating system, architecture, and commands for the build you tested. Report skipped platforms and whether the checks used real pi, fixtures, or the browser preview. Do not reuse results from a different build.

## Performance checks

The performance budget is in ADR-013. Record measurements for the build under test.

Automated checks count work (calls, entry reads, mounted rows, bytes read), not time. They run in the normal Go and Vitest suites. CI does not time the ADR-013 budgets: the timings stay manual records on the delivery machine.

Measure again when you change one of these paths. The table lists the work counts that guard each one.

| Path | Automated work count |
| --- | --- |
| Session first paint | The display read reads at most `maxBytes + 1` bytes (`TestReadBudgetBoundsOversizedLineAndFork`, `TestReadBudgetExactSize` in `internal/sessions`). The entries are folded once (`lib/transcript-folder.test.ts`). The list mounts a bounded window of rows (`components/SessionTranscript.test.ts`, "long transcript"). The time to first paint is manual. |
| Session list scan | Tail bytes plus one block; only lines that contain the token are parsed; tails are read only for the rows returned (`TestTailScanParsesOnlyBlocksWithToken`, `TestListReadsTailsOnlyForKeptRows`). |
| Command palette search | `Search` reads each session through `readAt(…, maxSearchBytes)` (`internal/sessions/sessions.go`), so the read budget tests above bound the bytes per session. `TestSearchMatchesOnlyTitleOfTruncatedSession` checks that a truncated session matches on its title only; it counts no bytes. |
| Streaming text updates | Text and thinking deltas read as many settled entries on 2,000 turns as on 50 (`store/chat.test.ts`). The fold reads only what the event affects and keeps the other row objects (`lib/transcript-folder.test.ts`). Only the changed row renders (`components/SessionTranscript.test.ts`, "transcript rows"). Settled code blocks are not highlighted again, and Streamdown's options keep their identity (`components/Markdown.test.ts`). |
| Streaming tool output in a long session | `tool_execution_start`/`update`/`end` read as many settled entries on 2,000 turns as on 50 (`store/chat.test.ts`). Entry and run reads per event (`lib/transcript-folder.test.ts`). |
| Find in chat | Each row's text is folded once (`lib/transcript-search.test.ts`, "findInTranscript cache"). One `findInTranscript` call per keystroke on 2,000 rows (`components/SessionTranscript.test.ts`). |
| Memory and scrolling in a long session | 200 and 2,000 rows mount the same number of rows, at most the viewport rows plus twice the overscan (`components/SessionTranscript.test.ts`, "long transcript"); a focused row adds at most one ("transcript semantics"). |
| Cached session switch | None. A switch folds the target session's entries once. |

When you measure, record:

- Data size.
- Machine and OS.
- Cold or warm cache.
- Command.
- Result.

Recorded measurements:

- Session list title scan (ADR-013 row, #51), 2026-12-01.
  - Data: a 64.0 MB session generated by the benchmark (an early rename in the 4 MB prefix, then 8 KB tool results built from the package's Go source).
  - Machine: Linux x86_64, Intel Xeon Platinum 8259CL, 2 vCPU, a shared development host. This is not the delivery machine.
  - Cache: warm page cache.
  - Command: `TMPDIR=<scratch> go test ./internal/sessions -run '^$' -bench ScanFileLarge -benchtime 50x -count 5`.
  - Result: `scanFile` without a tail rename took 24.6–27.3 ms (median 26.3 ms); with a tail rename it took 12.6–20.3 ms (median 14.2 ms). The prefix-only scan before #51 took 12.2–16.4 ms (median 13.7 ms) on the same file. Without the `_info"` block filter, the scan without a tail rename took 59–71 ms. This is within the 50 ms budget. Reading the 4 MB prefix and the remaining 60 MB already takes about 25 ms on this host, so the scan cost is close to the cost of reading the file. The session list scans tails only for the rows it returns, and the cache keeps the result until the file changes. The delivery machine has not been measured.
- Streamed reply rendering (ADR-013 "Streaming text updates" row, #140), 2026-12-03.
  - Data: a synthetic assistant reply streamed into the real `Markdown` component. Fixed steps: repeated sections of a heading, a paragraph, nested lists, a 5-line code block, a table, and a quote, at 2k, 10k, and 40k characters, one update per 16 ms. Token replay: a 12,433-character reply with 14 code blocks (TypeScript, Go, Bash, Python, JSON), 14 tables, lists, and quotes, split into 4,580 pi-style token deltas (words, numbers, punctuation, whitespace runs) and sent one per 16 ms, the cadence of the Go coalescer.
  - Machine: Linux x86_64, Intel Xeon Platinum 8259CL, 2 vCPU, a shared development host, Google Chrome through Playwright, 1280×900 viewport, 760 px column, the app's `styles.css`. This is not the delivery machine.
  - Cache: warm (grammars, fonts, Mermaid, and KaTeX loaded by a warm-up run).
  - Command: a throwaway page built with `vite build` (production React) and served by `vite preview`; main-thread task time is the CDP `Performance.getMetrics` `TaskDuration` delta over the stream, divided by the number of updates. "Before" passes `shikiTheme={["github-light", "github-dark"]}` inline; "after" omits it. The page is not committed.
  - Result, fixed steps: at 10k characters 9.4 → 4.7 ms per update; at 40k characters 19.4 → 8.5 ms, and the stream finished in 10.7 s before and 8.4 s after against an ideal 8.0 s.
  - Result, token replay (3 runs each): 7.2–10.5 → 2.8–3.0 ms per update; 33.0–48.3 → 13.0–13.5 s of main-thread work in total; the stream finished in 84.9–91.0 s before and 74.9–75.0 s after against an ideal 73.3 s. The urgent render of each update (before `useDeferredValue` catches up) took a median of 2.3–2.7 ms (p95 4.1–8.7 ms) before and 0.1 ms (p95 0.2 ms) after, because Streamdown's root memo now holds.
  - The mock reply of the browser smoke (502 characters, 84 updates, ideal 2.0 s) takes about 2.5 s in a production build of the whole app with or without the fix, and 5–7 s on the dev server: the dev-server time is development React and the app around the transcript (#25), not Markdown. The delivery machine has not been measured, and neither has WebKit.

## CI

`.github/workflows/ci.yml` runs:

- Go format, module tidiness, build, vet, and tests under `-race`.
- Six cross-compile targets (build only).
- Frontend format, lint, type checks, bridge tests, the real pi tests (`scripts/test-real-pi.sh`, with Go from `go.mod` without the Go cache and Node 22.23.5), Vitest, the browser smoke (after `google-chrome --version`), release helper and workflow tests, and the release's web step (`release.sh web`: build, crash probe check, notices), uploaded as `ci-web`. The browser smoke uses the runner image's Google Chrome; `release.yml` calls `ci.yml`, so a broken Chrome on the runner image also blocks a release.
- Documentation build.
- The Windows and Linux packages (`package / windows`, `package / linux`): `.github/workflows/package.yml`, the release's packaging workflow, signed with a disposable update key. It builds the NSIS installers, deb, rpm, and update archives for amd64 and arm64 on Linux, verifies the update manifests, and checks each installer's payload against its update archive and the Debian and rpm metadata. See [Release workflow](release.md#release-workflow).
- Install checks for those packages (`install / windows (amd64)`, `install / windows (arm64)`, `install / deb (amd64)`, `install / deb (arm64)`, `install / rpm (amd64)`, `install / rpm (arm64)`): `.github/workflows/install.yml` installs each package on a clean Windows runner or in an `ubuntu:24.04` or `fedora:45` container, checks the installed files, version resource, uninstall entry, shortcuts, desktop entry, and linked libraries, and removes it again. The app is never launched. See [Release workflow](release.md#release-workflow).
- Windows Go vet and tests for the whole module under `-race` (`windows-go`), with the skip check above. They include `internal/auth` (ConPTY round trip, `pi.cmd` wrapper, process tree after Cancel and shutdown) and `internal/app` (pi resolution with the fake pi).
- macOS Go tests for `internal/auth`, `internal/shellpath`, `internal/piinfo`, `internal/agent`, and `internal/app` under `-race`, then the macOS app package. The tests use synthetic child processes (the test binary acts as the login shell or pi), and the sign-in test runs its PTY round trip on the macOS runner. Only the real-pi integration tests skip; the `frontend` job runs them.

`.github/workflows/security.yml` runs govulncheck (symbol level, GOOS linux, darwin, and windows) and `bun audit` (the root lockfile and the two in `scripts/pi-contract`) on PRs that change dependencies, on `main`, and weekly. It blocks; acknowledgements are in `scripts/audit-allow.txt`. See [Dependencies](development.md#dependencies).

`.github/workflows/release.yml` runs the release flow. It first runs all of `ci.yml` on the tagged commit, race detector included, and builds nothing until that passes; see [Release workflow](release.md#release-workflow). It does not publish a draft.

## Known gaps

- Windows and Linux lack full runtime QA. CI builds, inspects, installs, and uninstalls their packages on every change, but never launches the app.
- The packaged WKWebView has no automated UI test.
- The update install path needs manual verification.

Record a gap and its check scope in the pull request and the release checklist.

## Related

- [Local development](development.md)
- [Architecture and data flow](architecture.md)
- [Feature implementation](features.md)
- [Release](release.md)
