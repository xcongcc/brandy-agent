# Feature implementation

[English](features.md) | [简体中文](features.zh.md)

This page maps each user feature to its code path, data source, and tests. Read it before you change a feature.

## Session start and resume

`Agent.Start` validates the working directory, starts `pi --mode rpc`, and waits for `get_state`.

- A new session uses a generated app id as `--session-id`.
- A resume uses `--session <path>` and still gets a new app id.
- `--approve` is added only after project trust.
- The bridge loads with `-e <bridge>`; Start writes it first and requires its handshake before `ready` (see [Bridge handshake](architecture.md#bridge-handshake)).
- `fetchState` fills the model, session file, session name, and run state.

The manager maps the app id to the process. The process owns stdin, stdout, stderr, pending calls, and the stderr tail.

`onExit` removes the session from the map and emits a `status: exited` event with the exit reason and stderr tail. A pending call keeps a response pi wrote before exiting; one without a response gets an exit error. [Architecture](architecture.md#rpc-frames) describes the exit order and write deadlines.

Tests: `internal/agent/manager_integration_test.go` (opt-in real pi), `internal/agent/coalesce_test.go`, `internal/agent/process_test.go`, `internal/agent/process_io_test.go`.

## Chat tree and deletion

`Sidebar` shows projects as expandable tree nodes. Each node lists its live and recent sessions in compact single-line rows, with companion avatars where applicable. A chat row has a trash icon for single deletion; from the keyboard, Delete or Backspace on the focused chat does the same. Select chats turns rows into checkboxes and shows a bulk delete action.

The sidebar search matches project names, project paths, and chat titles. A project match shows all its chats; a chat-only match shows the project with the matching chats. `useProjectSessions` loads up to 20 sessions per recent or selected project in parallel. It refreshes when the recent projects, selected project, or open session paths change. Its stable refresh callback reads the latest committed project inputs, including when called after an asynchronous operation. Only the latest refresh may publish results, even when it has no projects to list.

`App.tsx` opens one confirmation for all target paths. It closes each live session with `Agent.Close`, then calls `Sessions.Delete` for the file. `Sessions.Delete` moves the file to the system Trash; project files are untouched.

Tests: `frontend/src/store/chat.test.ts` covers close during start; delete uses the existing session service.

## Generated session titles

The bridge titles a new session after its first settled run with the session's model (`startTitle` and `callModelOnce` in `internal/bridge/bridge.ts`; see [One-off model calls](architecture.md#one-off-model-calls)). It writes the title with `pi.setSessionName`, so the existing `session_info_changed` path in `internal/agent/manager.go` and `frontend/src/store/chat.ts` shows it, and closed rows read it from the file. No title code exists in Go or the frontend besides the setting.

The setting is `settings.AutoTitle` (version 6, default on), set through `SetPreferences` (`autoTitle`) in Settings → Sessions. `Manager.Start` passes it as `BRANDY_AGENT_AUTO_TITLE`, so a change applies to sessions started afterwards. The browser preview emits a canned `session_info_changed` after the first mock reply of a new chat while the setting is on.

Tests: `internal/bridge/bridge.test.ts` (eligibility, input, cancellation, failures, `cleanTitle`, `callModelOnce`), `internal/settings/settings_test.go`, `internal/app/service_test.go`, `internal/agent/manager_test.go` (env), `TestAutoTitleRealPi` (opt-in real pi with a fake provider), `frontend/src/components/SettingsDialog.test.ts`.

## Compaction threshold

pi compacts by itself above `contextWindow - reserveTokens` (pi's `compaction.reserveTokens`, 16,384 by default). Settings → Sessions → Compact the context at sets `settings.CompactAt`, a share of the model's context window (0, the default, leaves it to pi; otherwise 50 to 95, offered as 50 to 90 in steps of 10). `SetPreferences` (`compactAt`) refuses other values, a stored value outside the range loads as 0, and `Manager.Start` passes it as `BRANDY_AGENT_COMPACT_AT`, so it applies to sessions started afterwards (ADR-038).

The bridge (`compactAtThreshold` in `internal/bridge/bridge.ts`) checks only after the `agent_settled` of a run that was not aborted, never between turns: `ctx.compact()` starts with `abort()` and would cancel a running turn. It decides on the next macrotask (`setImmediate`), after pi has started any prompt or message it deferred during `agent_settled`, and stops checking once `session_shutdown` arrives. It calls `ctx.compact()` without awaiting it when `ctx.getContextUsage().percent` is at or above the threshold, pi is idle with no pending message, pi's `compaction.enabled` is not false (the model picker's Auto-compact switch), pi did not start a compaction during the run (`session_before_compact` since `before_agent_start`), the last reply neither failed nor was aborted, the branch does not end in a compaction, and pi's cut point leaves something to summarize (`hasSomethingToCompact` repeats pi's `findProjectedCutPoint` and `prepareCompaction` with pi's four-characters-per-token estimate and `keepRecentTokens`). A first message larger than `keepRecentTokens` leaves nothing before the cut, so it starts nothing. Command output kept out of context (`!!`) counts nothing, as in pi 1.8. A check that throws clears the status and sends an error notice (`thresholdFailedNotice`, translated in `frontend/src/lib/bridge-notices.ts`) instead of ending pi. It sets the status `brandy-agent:compaction` to the threshold first and clears it when the compaction ends. After a failed or stopped threshold compaction it waits for a newer compaction entry before trying again.

pi reports this compaction with reason "manual". The reducer shows a "manual" `compaction_start` under the bridge's status as "threshold" (`compactionReason`), and `ExtensionStatusRail` hides the status. pi refuses a prompt during any manual-path compaction, so the reducer sets `compactionBlocksPrompt` for reason "manual" (and on reattaching to a session that is compacting outside a run), and `useChat.send` holds the message (`held`) until the compaction ends. While held, `Composer` is read only and says "Sends after the compaction · Esc cancels"; Esc or its cancel button calls `cancelHeld`, which keeps the message in the composer unsent. A prompt pi refuses with "compaction is in progress", because the compaction started after `send` checked, is held the same way until a compaction ends after the prompt was sent (`blocksEnded`, counted by the reducer at `compaction_end`); if one already ended before pi's answer arrived, as when a compaction fails at once, the prompt goes again at once. pi also refuses prompts during a tree navigation: `navigateTree` sets `navigating` until the new branch is shown, `send` holds a message meanwhile, and the end counts in `blocksEnded`; the hint then reads "Sends after moving in the session tree · Esc cancels". While held, the composer refuses a pasted, dropped, or picked file with a notice and disables Attach. During pi's own threshold or overflow compaction, which runs inside a run, the prompt goes at once and pi queues it.

Tests: `internal/bridge/bridge.test.ts` (threshold, skips, deferred decision, run-scoped pi compactions, failure re-arm, `keepRecentTokens`, `hasSomethingToCompact`, required APIs), `internal/settings/settings_test.go`, `internal/app/service_test.go`, `internal/agent/manager_test.go` (env), `frontend/src/store/session-reducer.test.ts`, `frontend/src/store/chat.test.ts` (hold, cancel, refused prompt, refusal after the compaction ended, tree navigation, reattach), `frontend/src/components/Composer.test.ts` (read only while held, files refused while held), `frontend/src/components/SettingsDialog.test.ts`; `TestThresholdCompactionRealPi` checks the order of events, a single compaction, no compaction after pi's own, none when the only prompt exceeds `keepRecentTokens`, and pi's refusal of a prompt meanwhile against the pinned pi versions.

## Context slimming

Slim context… (Session menu `slimContext`, command palette, `SessionActions`, and the context usage popover in `Composer`) opens `SlimContextDialog` for the active chat, which keeps that session key like the focus dialog. It reads the bridge's `brandy-agent:slim` status (`frontend/src/lib/context-slim.ts`), sums the turns at or past the chosen number of kept turns (1, 2, 3, 5, or 10; 2 by default), and shows the tool outputs, images, and thinking blocks that would go and pi's token estimate. Slim is disabled when nothing would change, while the status is missing, and while `canEditMessages` is false. `useChat.slimContext` calls `Agent.SlimContext`, which sends `/brandy-agent-slim <keep>` (1 to 100), then reads the branch and stats again like a deletion. `ExtensionStatusRail` hides the status.

The bridge (ADR-040; `slimContent`, `slimCandidates`, `pendingSlims`, and `withSlimmed` in `internal/bridge/bridge.ts`) records the slimmed entries as a `brandy-agent-slim` custom entry, slims them in `context`, `session_before_compact`, and `session_before_tree` while they are pending, and commits one `context_edit` with the slimmed content per entry at the next `turn_end` or `agent_before_settle`, in the same handler as deletions. The record folds into a "Context slimmed" transcript row (`kind: "slimmed"` in `lib/transcript.ts`) with the counts and the turns kept; after the commit, the slimmed rows carry pi's "Edited in context" mark. The browser preview publishes a fixed status and records a slim.

Tests: `internal/bridge/bridge.test.ts` (what is slimmed, turn ages and status, request and boundary commit, deletions first, compaction and tree preparation, refusals, ambiguous owners, pending state), `internal/agent/manager_test.go` (command and range), `frontend/src/lib/context-slim.test.ts`, `frontend/src/components/SlimContextDialog.test.ts`, `frontend/src/store/chat.test.ts`, `frontend/src/store/session-reducer.test.ts`, `frontend/src/lib/bridge-notices.test.ts`; `TestSlimContextRealPi` against the pinned pi versions.

## Companions

`CompanionSection` shows the companion files of the user and of the trusted project as an expanded list or a compact avatar view; project companions carry a Project marker. Selecting a companion starts a new chat in the project without sending a message; a hand-written file gets its UUID then. The sidebar and chat header both open the companion editor, which edits the name, description, role prompt, avatar, and the pi system prompt sections to leave out, and shows the file path. The sections are two groups of checkboxes, pi's built-in prompt and the user's and project's content; a group checkbox checks or clears its sections and shows a mixed state when only some are checked. Files that cannot be loaded are listed in a popover with their reason. A failed migration shows its error with Retry, and a damaged `companions.json` shows Reset. The list reloads when the window regains focus. See [Companions](architecture.md#companions) for the file format, the index, prompt injection, and session metadata.

Tests: `internal/companions/*_test.go`, `internal/agent/companions_test.go`, `internal/settings/companions_test.go`, `internal/trust/trust_test.go`, `internal/bridge/bridge.test.ts`, `frontend/src/components/CompanionSection.test.ts`, `frontend/src/components/CompanionDialog.test.ts`, `frontend/src/lib/companion-list.test.ts`, `frontend/src/lib/companion-hide.test.ts`; `TestCompanionHiddenSectionsRealPi` checks the request a real pi sends.

## Streaming

pi emits token deltas as `message_update` events. The Go coalescer merges them in a 16 ms window by session, type, and content index.

The frontend store keeps a `live` assistant object. `text` and `thinking` events update live blocks. `message_end` appends a full entry and clears the live object.

The session state and its event transitions live in `store/session-reducer.ts` (`reduceEvent`, `reduceExit`), which has no IPC, toast, or storage imports. `applyEvent` in `store/chat.ts` routes events to it and adds the side effects: stats refreshes and extension UI requests. When pi exits, `reduceExit` also drops the queue and the retry, since the process can no longer run them.

Edge cases:

- A non-delta event flushes pending text first.
- A tool call start and end flush text.
- Deltas with the same content index and type merge.
- The full message in `message_end` replaces the live blocks.

Tests: `internal/agent/coalesce_test.go`, `frontend/src/lib/transcript.test.ts`, `frontend/src/store/chat.test.ts`, `frontend/src/store/session-reducer.test.ts`.

## Transcript

`frontend/src/lib/transcript.ts` builds display items from:

- Session entries from JSONL or the live store.
- Live assistant blocks.
- Tool runs.

It pairs tool calls with tool results by id. An orphan tool result becomes its own row. Compaction and branch summaries become separators. Extension `custom_message` entries render from top-level `content`; a legacy `{role, content}` object also works. A `background-task-notification` entry becomes a compact notice with the task name, status, error, and exit code instead of raw XML.

pi's `context_edit` entries change what the model sees of an earlier user, assistant, tool-result, or extension message without changing the message (ADR-035). `sessions.Read` passes them with `targetId` and the raw `replacement`; they have no row. The latest edit of a target on the loaded branch marks its row "Removed from context" (`replacement: null`) or "Edited in context". A failed reply that pi removed, before an automatic retry or an overflow compaction, folds into a muted "Failed reply, removed from context" line that opens to the error. A failed reply with no content still has no row. An edit that arrives during a run targets an entry the page holds under a live id; the reducer sets `rereadAfterRun`, and after `agent_settled` the store reads the newest page again. The read is dropped when the entries changed while it ran, and the next settle reads again.

A user message or a reply can be deleted from the model context (ADR-037). Delete in its footer opens a confirmation that says the messages stay in the session file and free no disk space; Delete is offered only while the session is ready and idle, and a message a compaction summarized has a disabled Delete with a tooltip. The store resolves a live id to pi's entry like Fork from here (`persistedEntryId`, matched by role and timestamp), calls `Agent.DeleteMessages`, and reads the newest page at pi's leaf. Go sends `/brandy-agent-delete delete <entryId>`; the bridge refuses while pi runs, records `brandy-agent-delete` `{ ids }` with the whole turn of a user message or a reply's tool results, and applies it in the `context`, `session_before_compact`, and `session_before_tree` events until it returns pi's own `context_edit` drafts at the next `turn_end`. `lib/deleted-messages.ts` folds the records and edits on the loaded branch. `applyMarks` runs after the incremental fold, so a deletion or a compaction does not fold the history again: it turns the rows of each deletion record into one "N messages deleted" row (`kind: "deleted"`) that opens to the rows without actions, and marks compacted rows; `createRowMarker` reads only appended entries until one is a record, an edit, or a compaction. Undo (`Agent.RestoreMessages`, `{ restore }`) is offered while the record is pending (no pi edit and no later compaction) and sends one entry id of the record; the bridge restores the whole record. A reply takes only the matching tool results before the next user or assistant message, since providers reuse call ids across turns; each reply in a deleted user message's turn takes its results the same way, so a result past a `!` command goes with its call.

`SessionTranscript` uses TanStack Virtual. It renders the visible area and overscan, measures dynamic rows, and keeps the viewport pinned while the reader stays at the bottom.

History arrives in pages from the end (ADR-031). An open session holds the newest pages and `earlier`, the cursor of the page before them. Once the first scroll to the latest message has settled, reaching the top (the first row enters the virtual range) or Load earlier above the rows calls `loadEarlier` once; while it runs the button says Loading earlier messages… and stays focusable (`aria-disabled`). The store applies the page only if the session's path and cursor still match, prepends it, and takes the page's cursor. `session history changed` reads the newest page again with a notice; other errors show a toast and keep the cursor. A re-read after a tree move keeps the loaded pages when the new page's oldest entry is already loaded. When rows are prepended, the scroll offset moves by the distance the old first row moved, so the shown rows stay in place; if Load earlier had focus, focus moves to the first new row (P-092). The Plan tab folds `todoSnapshot` before the loaded entries. Find in chat and the Agents tab cover loaded entries only: while `earlier` is set they say "Earlier messages are not loaded." with a Load earlier action.

Thinking rows show the assistant message `durationMs` as an approximate
duration; pi records no separate thinking timer. Intermediate text that
accompanies a tool call folds into that segment's thinking row, so the final
answer reads alone. Each message footer shows its local wall-clock time;
assistant model, token, cost, and duration metadata appear on hover or when focus is inside the message. A run that
stops early shows its stop reason.

Markdown is lazy. `Markdown.tsx` configures Streamdown with code, math, CJK, and Mermaid plugins. The code font size comes from a CSS variable.

Find in chat searches data, not the DOM: the virtual list renders only a window of rows. `lib/transcript-search.ts` defines each row's searchable text (user text; an assistant answer's raw Markdown and error, unless the answer folds into a thinking row; branch summaries; extension messages) and matches it case-insensitively. Thinking, folded preambles, tool calls, and compaction summaries are collapsed and not searched. `TranscriptFind.tsx` keeps the current result by row id, so streamed updates keep it. A jump goes through `bindTranscriptViewport().reveal()`, which leaves follow mode before it writes: `virtualizer.scrollToIndex` brings an unrendered row in, then the first occurrence in the row is scrolled into view: `revealInScrollers` scrolls each scroll box inside the row that holds it (a code block or table capped in height, a wide line), and `scrollToOffset` moves the transcript. Results are computed once per keystroke, and each row's lowercased text is cached in a `WeakMap` by row object: text deltas re-fold only the live row; a tool update re-folds only the row that contains the call; a new entry folds only its own row and the row of the call it completes or approves; opening a session, switching branch, loading more, or a fork or clone folds every row. Occurrences in rendered rows (inside `[data-find-text]` elements) are located with DOM `Range`s over the text nodes, excluding code-block language headers regardless of hover state. A match only in Markdown syntax still counts as a row result and reveals the row's top. The ranges are painted with the CSS Custom Highlight API (`CSS.highlights`, `::highlight(transcript-find)` and `transcript-find-current`, colors `--find-match` and `--find-current`); the rendered messages are never changed. Where the API is missing (Safari and WKWebView before 17.2, older WebKitGTK), the current row's background is the only marker. A `MutationObserver` repaints the highlights once per animation frame as rows mount or stream: WebKit 18.2 does not paint highlights replaced synchronously on every streamed delta. `⌘F` has no WebView conflict: mygo's Edit menu has no Find item, WKWebView and WebKitGTK have no built-in find bar, and WebView2 handles browser keys such as `Ctrl+F` only with developer tools enabled.

The settled history is folded incrementally (`createTranscriptFolder` in `lib/transcript.ts`, used by `lib/use-transcript-items.ts`). The folder relies on an invariant of `ChatSession.entries`: entries only grow by appending to a copy of the same array, keeping the earlier entry objects, or are replaced by a fresh read with new objects. An O(1) check (the first entry and the previously last entry are the same objects, and the array is longer) decides whether the new entries were appended; then only the new rows are built, and a toolResult or approval entry, or a changed run, rebuilds just the rows that show that call. Anything else is a full fold: opening a session, branch navigation, load more, fork or clone, a shorter array, a removed run, an assistant call that pairs an earlier result shown on its own, or a context edit. Unchanged rows keep their objects, and `TranscriptRow` is memoized, so they do not render again while the chat streams. Because `memo` stops the root's re-render on a language change, each row subscribes to the locale itself, and a language change re-renders the rows.

Tests: `frontend/src/lib/transcript.test.ts`, `frontend/src/lib/transcript-folder.test.ts`, `frontend/src/lib/use-transcript-items.test.ts`, `frontend/src/lib/transcript-search.test.ts`, `frontend/src/lib/transcript-viewport.test.ts`, `frontend/src/components/SessionTranscript.test.ts`, `frontend/src/app/App.remount.test.ts`.

## Tool cards

Tool data comes from two sources:

- `tool_execution_start`, `tool_execution_update`, and `tool_execution_end` events create a `runs` record.
- Tool result messages in the transcript carry the final result.

`ToolCard` shows the tool name, target, status, duration, output, diff or patch, images, and arguments. Cards start collapsed and show no output preview; expand one to see the result. Long output (more than 900 characters or 12 lines) is clamped to 12rem with a Show all / Show less control; Show all raises the cap to 70% of the transcript's visible height (never below 12rem), and longer output scrolls inside the card. A tool call with `ask_user_question` becomes a question card with the selected answers; multiple questions show one at a time with previous and next controls.

The tool target comes from common argument shapes: `command`, `path`, `pattern`, `questions`, and `description`.

Tests: `frontend/src/lib/questions.test.ts`, `frontend/src/lib/transcript.test.ts`.

## Settings

`SettingsDialog.tsx` holds the selected section, the search, the pi path draft, and the dialog's save state. `components/settings/` has the section table and search match (`sections.ts`), the section list (`SettingsNav.tsx`), and one component per general section. Appearance and Notifications are separate sections; the standalone Providers page is gone, and signing in lives in Pi configuration → Models and providers. Pi configuration sections render through `PiConfigPanel` with a `section` prop; their components are in `components/pi-config/`. The panel stays mounted after the first visit and holds every section's drafts, so edits survive a section switch. Settings and the panel each run their writes through `useSaveAction` (`lib/use-save-action.ts`): one busy state that disables the controls that depend on it, and an error toast when a write fails.

Search matches section labels and setting keywords in the current language and opens the first match.

`Select` wraps Base UI Select; `Combobox` wraps Base UI Combobox with filtering and an optional popup side rail. The provider and model defaults use `Combobox`. The model list is scoped to one provider. When the provider is Automatic, the model popup shows a provider rail and the reader selects one provider to filter the list. Opening a combobox selects its current label, so typing filters the list instead of appending to the value. The session model picker has its own search field. The custom provider form's API field is an `Autocomplete`: any API name can be typed, and pi's API names are offered as suggestions.

The Skills section puts Add skill path above the list, filters skills as you type, and links to skills.sh. The Extensions section puts the extension path and package forms above their lists. The MCP section links to pi's MCP documentation.

Native selects and checkboxes are not used. `Checkbox` wraps Base UI Checkbox and is disabled explicitly inside busy fieldsets.

## Composer

`Composer.tsx` handles text, drafts, attachments, file search, commands, and the model picker entry point.

- Drafts save per session under the `brandy-agent:draft:` key. While a submission is pending, the composer blocks duplicate sends. It keeps the submitted draft and attachments until pi accepts the prompt, and preserves edits made while waiting.
- `@` search calls `Files.Search`. The Go service caches the file list and ranks paths by basename and path score.
- `/` lists commands from `get_commands`.
- Images up to 10 MB and text files up to 512 KB become attachments.
- The send key comes from `settings.sendOnEnter`.
- Chat prompts default to `streamingBehavior: "steer"`. pi starts or queues the prompt based on its current state.
- `QueuedMessages.tsx` shows pi's queue (`queue_update`) and automatic retry (`auto_retry_start`/`auto_retry_end`) above the composer. Edit queued messages calls `Agent.ClearQueue` (`clear_queue`), which removes every queued steering and follow-up message and returns only their text; the store puts it before the current draft. pi has no per-message removal. Queued images and extension custom messages queued with `deliverAs` are dropped, because `clear_queue` clears pi's whole agent queue but returns only user text.
- Stop follows pi's documented Esc behavior: while the session is streaming it always sends `clear_queue` first (the local queue can lag a prompt pi has just queued), restores the returned text, then sends `abort` even if `clear_queue` failed. Without it, `abort` lets pi run the remaining queued messages.
- Stop retrying calls `Agent.AbortRetry` (`abort_retry`). pi cancels only the wait before an attempt, so the button shows only during the countdown and the store sends nothing once the wait is over. The store marks the session (`retryCancelling`; Stop sets it during the wait and during a running attempt, because pi's abort ends both with "Retry cancelled"); pi's closing `auto_retry_end` hides its error only when it is "Retry cancelled", and the next `auto_retry_start` clears the mark, so a later real failure is still shown. While pi retries, the retry row shows the model error instead of the banner; an unrelated earlier error stays in the banner. The countdown counts down to `auto_retry_start.delayMs` after the event.
- Deleting session files removes their stored drafts (`discardDraft`), so a later file at the same path starts empty.
- `QueuedMessages.tsx` also shows a compaction in progress with pi's `compaction_start.reason`: manual, threshold (the context reached pi's limit or brandy's [compaction threshold](#compaction-threshold)), or overflow (the request did not fit; pi compacts and retries once). An unknown reason is shown as is. `SessionAnnouncer` reads the start of a compaction with the reason; the row itself is not a live region.
- The error banner keeps the source of its error (`errorSource`, ADR-035): a failed reply (`message_end` with `stopReason` "error", or a retry that ran out), an overflow that pi could not recover from (`compaction_end` with reason "overflow" and `errorMessage`), or a failed or aborted compaction. For those it offers Compact context and Dismiss; Compact context is left out when pi said there is nothing to compact or the context is already compacted. Other errors keep Close, which closes the session; so does any error once pi has exited, because `reduceExit` drops `errorSource` and the banner gets a source only while the session is ready. The banner returns focus to the composer when it leaves while holding focus (`useFocusLeave`), and Compact context moves focus there before the button is disabled. `lib/compaction-notices.ts` maps pi's compaction messages to copy that says what to do next and shows unknown ones as is. `compaction_start` with reason "overflow" clears a failed reply's error, because pi is recovering from it; a successful `compaction_end` clears any error with a source. The page does not match pi's overflow patterns; it learns that an error was an overflow only from those reasons.
- Compact context (menu, shortcut, context panel, or banner) calls `useChat.compact`. Success clears an error with a source, marks the context size unknown, and asks for the stats again, because pi sends no `agent_settled` after a manual compaction; any successful `compaction_end` also refreshes the stats. pi's refusal (`pi compact: …`) shows no toast, since its `compaction_end` puts the reason in the banner. A compaction that passes the deadline of `Manager.Compact` (180 s; the toast names no duration, so it cannot drift) shows a warning toast: pi may still finish it and send `compaction_end`.
- Compact with focus… (Session menu, command palette, session actions menu, and the context panel) opens `CompactFocusDialog` and runs the same path with the user's text as the `compact` command's `customInstructions`; pi 1.6 and later append it to the summary prompt as "Additional focus". Plain Compact context stays one action everywhere, so the dialog is an extra path, not a step in front of it. The dialog belongs to the chat that was active when it opened (`SessionCompactFocusDialog`): the native menu stays usable while it is open, so a chat switch underneath does not retarget it. It shows that chat's compacting state and closes when that chat stops running. It closes when the compaction starts and leaves the progress row, the announcer, and the toast to report it. `Manager.Compact` takes the focus as an optional argument instead of a second bound method: it trims the text, replaces invalid UTF-8, sends nothing for a blank focus, and cuts at `MaxCompactFocus` (4,000) runes, so a cut never splits a CJK character. The page counts the same limit in code points (`lib/compact-focus.ts`) and disables Compact over it, so the cut only guards the IPC boundary. pi's own summary prompt is already a structured handoff checkpoint (goal, constraints, progress, decisions, next steps, critical context), so brandy adds no handoff preset; it also does not save summaries to a file, since the summary already lives in the session's `compaction` entry.
- After a compaction pi reports `contextUsage.tokens` and `percent` as null until the next reply. The reducer drops the old size on a successful `compaction_end`, and the context button shows "?" with "Context compacted; the size is known after the next reply" instead of 0% or the old percentage.
- Clicking the context percentage opens a panel with the exact used and total token counts, an estimated split by system prompt, tools, skills, project context, and messages, the free space, and a Compact context action. `sessions.Read` reconstructs the current system prompt from system-message patches and the latest compaction snapshot; category values use pi's character-based estimate and are labeled as estimates. In a companion chat the page subtracts the sections the companion hides (`lib/companion-hide.ts`), using the per-section estimates `sessions.Read` returns.

Tests: `frontend/src/store/chat.test.ts`, `frontend/src/store/session-reducer.test.ts`, `frontend/src/components/QueuedMessages.test.ts`, `frontend/src/components/CompactFocusDialog.test.ts`, `frontend/src/lib/compact-focus.test.ts`, `frontend/src/components/SessionErrorBanner.test.ts`, `frontend/src/lib/compaction-notices.test.ts`, `internal/agent/manager_test.go`, `internal/files/files_test.go`, `internal/sessions/sessions_test.go`; `TestContextOverflowRealPi` checks pi's overflow recovery events and the `context_edit` it writes; `TestAutoTitleRealPi` checks that a focus reaches pi's summary request. Deleting messages: `frontend/src/lib/transcript.test.ts`, `frontend/src/components/DeletedMessages.test.ts`, `internal/bridge/bridge.test.ts`, `internal/sessions/sessions_test.go`; `TestDeleteMessagesRealPi` checks the request, compaction, edits, undo, and branch scope against pi.

## Trust

`internal/trust/Inspect` builds the resource list.

- It checks `.pi` resources in the workspace root.
- It checks `.agents/skills` in the workspace and every ancestor.
- It excludes the user's own `~/.agents/skills`.
- It reads the saved brandy decision, then the nearest ancestor record in `~/.brandy-agent/agent/trust.json`. It does not use the terminal pi trust file.
- An undecided project shows the trust dialog.
- Trusting stores a fingerprint of the resources. If they change in any way (added, removed, or edited files), the project is undecided again and the dialog opens with "Project resources changed" and the current list. Explicit denial is kept.
- An older trusted decision without a fingerprint, or a pi `trust.json` approval, is adopted with the current fingerprint on first use without a dialog.

`Agent.Start` resolves the same state and starts a trusted project with `--approve`; the page does not send a trust flag. If saving the decision fails, no session starts. brandy never writes the pi trust file.

Tests: `internal/trust/trust_test.go`, `internal/trust/snapshot_test.go`, `internal/agent/surface_test.go`, `internal/settings/settings_test.go`.

## Approvals and plan mode

`internal/bridge/bridge.ts` runs inside pi.

- The `tool_call` handler checks the gate, the session's permission mode, and the tool input. Order: plan-mode blocks, then gate off or Full access (`allow`) runs the call, then a session grant, then Smart (`classify`), then in Auto the floor and the AI check (ADR-026; see [architecture](architecture.md#approvals-and-plan-mode)).
- The gate (`BRANDY_AGENT_GUARD=on|off`) is fixed at spawn from Use brandy approvals and guard detection (`app.GuardGate`), so a change to the setting applies to sessions started afterwards and never reaches a running one. The mode (`smart` = Default, `auto` = Auto, `allow` = Full access) belongs to the session: the bridge restores the last `brandy-agent-permissions` custom entry from `getEntries()` on `session_start`, so tree navigation keeps it, and otherwise uses `BRANDY_AGENT_PERMISSION_MODE`, the settings default at spawn (or the mode chosen for a new chat, `StartRequest.PermissionMode`). Without an entry the bridge appends one in the first `before_agent_start`, so opening a session never writes its file. The `/brandy-agent-permissions <mode>` command switches immediately, even during a run, appends an entry, and republishes `brandy-agent:guard`; an invalid value or a closed gate changes nothing. Fork and clone run in the same pi process: the bridge keeps the last file and mode on a `Symbol.for` global and, on `session_start` with `reason: "fork"` and a matching `previousSessionFile`, appends that mode to the new session. The status is `brandy-agent:guard` = the mode, or unset while the gate is off; the composer chip reads it and the status rail hides it.
- Smart checks destructive shell, sensitive files, outside-workspace paths in shell commands and edits/writes, and change tools. Shell path tokens include drive-letter, UNC, and backslash-relative paths; on Windows they are compared with Windows path rules.
- The approval dialog's select title is `brandy-agent:approval` plus one line of JSON with risk codes, floor codes, and the AI check's note; `frontend/src/lib/approval.ts` parses and translates it. AI-approved calls get a `brandy-agent-approval` entry, shown as an Auto-approved badge on the tool card.
- For `read`, `grep`, `find`, and `ls`, Smart checks only the `path` argument against sensitive files and `~/.ssh`, `~/.aws`, and `~/.gnupg`, plus the exact paths `auth.json`, `models.json`, and `mcp.json` in `PI_CODING_AGENT_DIR`, and checks a `grep` `glob` whose last segment aims at a sensitive file name: a literal segment is tested like a path, and a pattern counts when it matches a sensitive sample name and none of `a.ts`, `a.json`, `README.md`. A `grep` whose search root is the agent dir or a parent asks unless its glob cannot match the three agent files. A `grep` rooted at a parent of `~/.ssh`, `~/.aws`, or `~/.gnupg` asks unless its glob's directory part rules that directory out. Path comparisons fold case on macOS and Windows. Reads outside the workspace stay silent because pi loads skills and docs from there.
- Paths are normalized like pi's tools: a leading `@` is dropped and `file://` URLs become paths.
- `internal/guard` reports a known guard only when `settings.json` `packages` lists it (npm name without version; Git URL or local path by last segment; `extensions: []` excluded). Tests: `internal/guard/guard_test.go`.
- A session grant key is `tool + command or path`, plus the `grep` glob.
- A denied call returns `{ block: true, reason }`.
- Plan mode limits the active tool set, injects instructions, and blocks change tools and common mutating shell commands.
- Plan state is stored in a `brandy-agent-plan` entry and restored on session start without appending one.
- Plan approval: the bridge publishes the plan reply's entry id as `brandy-agent:plan-candidate`; `PlanApprovalDock` offers it while the session is idle (`lib/plan-approval.ts`). Approve sends `/brandy-agent-plan approve <entryId>`; the bridge rechecks the id, turns plan mode off, and sends a `brandy-agent-plan-execute` custom message that starts the run. The transcript shows that message as a "Plan approved. Starting." marker, not its model input. See ADR-009.

Tests: `internal/bridge/bridge.test.ts`.

## Changes, files, and Git

`internal/gitx` reads Git state with fixed timeouts, and only for a trusted project (ADR-021; the wiring and hardening are in [architecture](architecture.md#git)).

- Every command sets `GIT_LITERAL_PATHSPECS=1`, so a path such as `a*` or `[id].tsx` names only that file.
- `Status`, `Diff`, and `Revert` resolve the repository top level once and run Git there. Row paths are root-relative, and `Diff` and `Revert` take the same paths, also when the project is a subdirectory of the repository. `Status.root` is that top level; the diff dialog's Reveal joins it with the row path, while the file preview's Reveal joins the project path with the listed path. Both call `revealFile` in `frontend/src/lib/reveal.ts`, which shows a failure as a toast; `Desktop.Reveal` only shows the item in the file manager.
- `Status` parses `status --porcelain=v1 -z` and `diff --numstat -z`. A rename or copy in either column carries the old path in the next record.
- A rename uses the new path for its stat.
- `Diff` returns the `HEAD` diff or a full addition for an untracked file.
- Untracked line counts and the untracked diff read a file only when it resolves inside the repository, is a regular file, and is at most 2 MiB. The open does not block or follow a final symlink, the opened file must be the one that was checked, and the read itself is bounded. Otherwise the count is 0 and `Diff` returns an error message instead of a diff.
- `Revert` runs `status -z -- <path>` first and continues only when it returns exactly one record whose path equals the request and is not a directory. Untracked, added, renamed, and copied records are refused because they have no `HEAD` version at that path; the Changes panel hides Revert for them. It then uses `git restore --source=HEAD --staged --worktree`.
- `Status` reports `staged` (index column) and `unstaged` (working-tree column) for each row; a partly staged file has both. The row checkbox is checked, mixed, or clear from them; clicking it runs `UnstageFile` for a fully staged row and `StageFile` otherwise, and is disabled for a conflict (`U`).
- Staging and commit follow ADR-042. `Hunks`, `StageHunks`, `UnstageHunks`, `DiscardHunks`, `StageFile`, and `UnstageFile` read the whole `status -z` and continue only when exactly one record has the requested path, so a staged rename keeps its old path. `Hunks` returns both sides of one path with each hunk's id, header, lines, and counts, or `whole` with a reason (`untracked`, `conflict`, `binary`, `new`, `deleted`, `renamed`, `submodule`, `symlink`, `large`, `other`) and, for text, the side's patch; `modeChange` marks a mode change that hunk staging leaves out. The hunk writes take at most 10,000 ids of 64 lowercase hex digits, rebuild the patch from the current diff, and return `ErrStale` when an id is missing. `Commit` takes the message and returns the short hash and subject.
- The diff dialog lists the Unstaged and Staged sections of `Hunks`, each with a select-all checkbox and one checkbox per hunk named by side and line range ("Unstaged hunk, Lines 12–19"). Stage selected, Discard selected (after a danger confirmation), and Unstage selected act on the chosen ids; a whole side offers Stage file or Unstage file with its reason. After every action, success or not, the dialog reads the hunks again, clears the choice, refreshes the panel, and moves focus to its body when the focused control is gone. Copy patch still copies the `HEAD` diff from `Diff`.
- The commit box below the Changes list (only once Git runs) has a message field and Commit, disabled until the message is not blank and a file is staged; `Mod+Enter` in the field commits. A success toast names the hash and subject and clears the field; a refusal keeps it. Its hint says hooks and commit signing do not run.
- Worktree list, add, and remove wrap `git worktree`. `AddWorktree` returns `trustSaved`: the new worktree received the source project's trust, or it was created but asks for trust when opened.
- In an untrusted repository `Status` returns `needsTrust: true` with the repository root and runs nothing; the other methods return `ErrUntrusted`.

`internal/files` lists Git files in a trusted repository and otherwise walks the workspace (the walk does not read `.gitignore`), caches the list for 20 seconds per workspace and source, and previews files with a size limit. Preview resolves symlinks and checks the workspace boundary.

`RightPanel` keeps only the selected tab and renders `ProjectPanel` keyed by the project path. A project switch therefore drops the previous status, file list, search, open diff or preview, and pending revert confirmation instead of letting them act on the next project. `ProjectPanel` reads `Desktop.WorkspaceTrust` when it mounts, after every trust dialog (`trustRevision` from `App`), and on Refresh. The status, file list, and search wait for that read. Git status runs only when `canRunGit` (`gitAllowed` and a `gitRoot`); the file list and search always run, and the backend walks the folder when Git is not allowed. Changes shows "Not a git repository" without a button when there is no `gitRoot`, the trust state with Review trust (and the shared Git directory when `gitCommonDir` is set) when Git is not allowed or `Status` reports `needsTrust`, and the read error when trust could not be read.

The Files tab asks `Files.List` for 301 entries, shows the first 300, and notes when there are more. A non-empty query is trimmed and sent to `Files.Search` with limit 50 after a 100 ms pause, so it covers the whole cached list with the composer's `@` ranking (`Search` maps a limit above 50 to 12). Results show only when they belong to the current query, and the search reruns on the same triggers as the list. Both read the cached list, which stops at 50,000 files.

Tests: `internal/gitx/integration_test.go`, `internal/gitx/read_unix_test.go`, `internal/gitx/gate_test.go`, `internal/gitx/hardening_test.go`, `internal/gitx/entry_test.go`, `internal/files/files_test.go`, `internal/files/trust_test.go`, `internal/workspace/gitrepo_test.go`, `internal/trust/git_test.go`, `frontend/src/components/RightPanel.test.ts`, `frontend/src/components/WorktreeDialog.test.ts`, `frontend/src/components/TrustDialog.test.ts`.

## Pi configuration

`internal/piconf` reads pi's personal configuration in the brandy profile. Settings → Pi configuration → Defaults shows the actual agent directory and configuration file paths. Model discovery and in-app sign-in use the same profile.

- `Inspect` reads `settings.json` defaults and resources, `models.json` providers (including JSONC comments and trailing commas), discovered skill folders, extension folders that pi would load, package sources, and MCP servers as `List` returns them for the workspace's trust. User MCP servers are read without a workspace; project servers carry the trust state.
- Before trust, project-configured paths are listed without reading them. After trust, discovered project resources are listed with the active state; project defaults are reported separately so the user defaults stay editable.
- A fingerprint of the user-level configuration drives the confirmation banner. Its MCP part comes from the personal `mcp.json` alone (`userMcp`), so adding, changing, or switching a project override does not change it, and editing a personal server that a project overrides does. The startup "empty configuration" check uses the same personal list.
- Project `.pi/settings.json` must be missing or a regular file before it is opened; a FIFO or device is reported as a warning instead of blocking.
- `Models` runs `pi --list-models` and parses the provider and model columns for the default-model picker.
- `SetDefaultModel` writes only the personal default provider and model. `chooseModel` calls it after `set_model` confirms the requested pair, reports a save failure separately, and keeps the session's returned model. Startup, resume, and thinking changes do not call it.
- `PrepareThinkingOff` runs before `chooseThinking` sets **off** on an `openai-completions` reasoning model. For a `models.json` model with no `thinkingLevelMap.off` and no `compat.thinkingFormat`, on an endpoint pi does not recognise, it sends a few streamed probes and writes the request field that turns thinking off (`compat.thinkingFormat`, plus `off: "none"` for `openai`), or `off: null` when the model kept thinking. The store reloads the models of every open session after a write, then sets **off** or warns; a failed check writes nothing and keeps the level (ADR-032).
- `SetDefaultModel`, `SetDefaults`, `SaveProvider`, `RemoveProvider`, `AddPath`, `RemovePath`, `AddPackage`, and `RemovePackage` write pi's `settings.json` or `models.json` atomically. Each edit holds the file's lock (`settings.json.lock`, which pi also takes, or `models.json.lock`), so two saves cannot lose one change; unknown fields, legacy `skills` object fields, and per-model fields are preserved. A file with trailing data after the top-level object is not rewritten.
- `settings.json` is rewritten as plain JSON: numbers that brandy does not edit keep their original text; key order and formatting are rewritten.
- `models.json` is edited in place (ADR-027). Under the lock, brandy reads the bytes once and decodes them with its pi-compatible reader (`jsonx.StripJSONC` + `parseObject`: `//` comments and trailing commas, no block comments). `jsonx.Patch` diffs the decoded file against the edited value (models are matched by `id`), and `jsonx.ApplyPatch` applies the ops to the file through `github.com/tailscale/hujson`, rewriting only whitespace around inserted, moved, or removed values. Comments, trailing commas, key order, and number text outside the changed values stay. The result must decode to the edited value with the same reader, or nothing is written; no change means no write. A file the reader rejects is not written (`parse models.json: …`), and an edit hujson cannot apply returns `edit models.json: …; edit it by hand`. A missing, empty, or whitespace-only `models.json` reads as `{}`.
- `Inspect` lists a provider's models in file order, each with its editable fields (`id`, `name`, `contextWindow`, `maxTokens`, `reasoning`, `input`, the seven levels of `thinkingLevelMap` whose value is a string or `null`), `prevId` (its id as loaded), and `samplingParams`/`samplingParamsByThinkingLevel` as raw JSON for display; each provider carries `entryHash`, a hash of its entry without the API key. `input` holds only `text` and `image`; another value is shown as unset and left as written until the user edits it. An edited `input` must be one of those values, without duplicates. `SaveProvider` refuses an edit whose `entryHash` no longer matches the file (`models.json changed since this provider was loaded; reload it and try again`, which the page shows in its own words) and writes only the fields whose value differs from what it showed: an unchanged save writes nothing, and values it cannot show (`"reasoning": false`, `128000.5`, `1.5e5`, `"16k"`, a numeric level, an empty or non-string provider name) stay as written. In `thinkingLevelMap` only the changed levels are written; other keys stay, and a map left empty is removed. A model is matched to its file entry by `prevId`; a row without one takes the entry with its id only when no other row claimed it, so a renamed model keeps every other field and a new model under the old id starts empty. An edited level must be one of the seven, and an edited value must be non-empty after trimming, at most 100 bytes, and free of control characters; values already in the file are not checked again (ADR-027).
- A user `settings.json` path that names exactly a listed resource (a `SKILL.md` names its skill folder) attaches to that row as `userRef`, so the remove button can delete the declaration and the resource stays listed. An exact declaration takes over a `userRef` that the row inherited from a declared folder. A declared folder with no row of its own gets a folder row; when pi already lists the folder's resources, that row is active like them. `stillDiscovered` marks a `userRef` whose removal keeps the resources loaded, and the confirmation says so. Project declarations never set `userRef`.
- `Inspect` returns only `apiKeySet` and `apiKeyEnv`; a stored key never reaches the page. A saved key goes to `models.json`, and the input stays blank on the next edit.
- Package declarations are written, not installed. pi installs them at session start.
- `ListModels` lists a provider draft's models for "Fetch models" in the provider form ([Provider model list](architecture.md#provider-model-list), ADR-028). It never writes: picked IDs only change the draft, and `SaveProvider` saves them as before. The default model is not touched. `ProviderModelFetch.tsx` keys a fetched list by the draft's API, base URL, key, clear-key flag, and, for an existing provider, its id; a change aborts the call through the mygo signal and drops the list. The picker is `MultiCombobox`, which shares `Combobox`'s rows and filter and shows at most 200 matches. A picked or bulk-added model gets the parameters the provider declares (`lib/fetched-params.ts`, `listedToRow`); a row already in the draft is never changed. Declared input modalities come from `modalities.input`, then `architecture.input_modalities`, and keep only `text` and `image`; `supports_vision: true` applies only when neither is a list. Only a declared image writes `input`, so a text-only declaration leaves pi's default in place. The composer warns when an attached image meets a model whose `input` lacks `image`. "Add all (N)" adds the fetched models not yet in the draft, in list order, up to `MAX_PROVIDER_MODELS`; N is the count it will actually add, and a cut list says how many were skipped. `ProviderForm` keeps a note per added row (invalid declared values, token fields the provider did not declare), keyed by the same request key as the list, so a change that drops the list drops the notes; editing a field drops what its note said about it. Notes are never sent to Go or saved.
- `Speak` and `SpeechVoices` serve Settings → Voice ([Speech](architecture.md#speech), ADR-034). `VoiceSettings` keeps a draft of `settings.speech` and saves it whole with `SetPreferences`; the preview speaks the draft, saved or not, with one fixed sentence. The service select lists `models.json` providers that have a base URL and an OpenAI API type (or none), keeps a saved provider that is gone, and ends with "Another address", which shows the base URL and key variable fields. "Load voices" fills a select beside the typed voice ID; it shows each voice by its name with the ID in parentheses, or by the ID alone, and choosing one fills in the ID. The preview button is Preview voice, a spinner with Stop preview while the request waits for audio, and a stop square once audio is queued; editing a field, leaving the section, or closing the dialog stops it. A failed preview shows the problem text in the section's status line, without a toast and without a retry. The "Read replies aloud" checkbox is `speech.enabled`, saved with the rest of the draft.
- Read aloud ([Speech](architecture.md#speech)): with `speech.enabled` and a complete service, `AssistantMessage` shows a Read aloud button beside Copy, under the same condition as Copy (a finished reply whose text is not folded into thinking) and only when `speechText` leaves something to read. The button is Read aloud, a spinner with Stop reading until the first audio is queued, then a stop square. It is hidden until hover or focus like Copy, and stays visible on the reply being read. One reply is read at a time: reading another stops the first, and clicking the one being read stops it. Showing another session or turning read aloud off stops it and cancels the request. A failure shows the toast "Couldn't read the reply aloud" with the problem text. On a service with voice sessions the parts of a reply are read as turns of one session, so the voice keeps its intonation across them; there is no setting for it.
- Auto read: while read aloud is available the composer has an Auto read switch (`readAloud.setAuto`), off at every start and not saved. It reads what the assistant writes in answer to a message sent from the composer while it is on, in the chat shown, as it is written: `App` calls `readAloud.prime()` and `arm(key)` when the message is sent, and `ActiveTranscript` calls `follow(key, runMessages(items), running, stopped)` whenever the transcript changes. It follows the text that arrived, not the paced text the transcript shows (ADR-036). `runMessages` (`lib/transcript-search.ts`) lists the assistant messages after the last user message with all of their text, so a preamble before tool steps is read too. Of a message still being written, the sentences that are finished are taken; the rest is taken when the message ends. One read covers the whole run. Turning the switch on reads nothing that is already there; loading a session, reconnecting, and re-rendering read nothing, because only text written after a message was sent is taken. The read ends when the run is stopped or fails, when the reply being read is clicked or reading is stopped, when the switch is turned off, and when another chat is shown. The next message's reply takes over from one still being read. The read is complete when the run is seen ended after it was seen at all, running or by a message it wrote: the page renders snapshots, so a quick run may never be seen running. A message whose send failed is disarmed (`unsent`). A run read this way is not kept for replay: Read aloud on one of its replies afterwards asks the service again.

Tests: `internal/piconf/piconf_test.go`, `internal/piconf/listmodels_test.go`, `internal/piconf/listparams_test.go`, `frontend/src/lib/fetched-params.test.ts`, `internal/piconf/configvalue_test.go`, `internal/piconf/speech_test.go`, `internal/piconf/speech_session_test.go`, `frontend/src/lib/speech.test.ts`, `frontend/src/lib/speech-player.test.ts`, `frontend/src/lib/speech-text.test.ts`, `frontend/src/lib/read-aloud.test.ts`, `frontend/src/lib/transcript-answer.test.ts`, `frontend/src/components/settings/VoiceSettings.test.ts`, `frontend/src/components/pi-config/ProviderModelFetch.test.ts`, `frontend/src/components/ui/combobox.test.ts`.

## MCP

`internal/mcp` reads `~/.brandy-agent/agent/mcp.json` and the project’s `.pi/mcp.json`.

- `List` follows the workspace's effective trust (`trust.Trusted`, the same lookup as `piconf`). In a trusted project it merges project entries over user entries; a project entry can override only `enabled`, `exposure`, and `toolExposure`. Before trust, user entries are listed as pi runs them and each project entry is a separate row marked `untrusted`, even when it has the same name. The bound `MCP.List` also returns `projectTrusted`.
- Project writes (`Add`, `SetEnabled`, `Remove` with `local`) are rejected with `ErrProjectUntrusted` before trust. The MCP dialog disables the project-local option and the controls of untrusted rows and explains why.
- `.pi/mcp.json` must be missing or a regular file before it is opened. A project write follows symlinks, including in `.pi`, and refuses a target outside the resolved workspace. Personal `mcp.json` paths are not checked, so a dotfile symlink keeps working.
- `Add` rejects an existing name and writes a simple entry.
- `SetEnabled` changes only the `enabled` field of the selected file.
- `Remove` deletes the entry from the selected file.
- Each edit reads, changes, and writes the file while holding `mcp.json.lock` (for a project file, on the checked target), so two edits cannot lose one change. `writeConfig` keeps unknown top-level keys and writes atomically with mode 0600.

Tests: `internal/mcp/mcp_test.go`.

## Extensions and dialogs

pi sends `extension_ui_request` records. Go forwards them as `extension-ui` events without passing them through the event reducer.

The frontend handles:

- `notify`: toast.
- `setStatus`: status rail.
- `setWidget`: widget area when the setting is on.
- `setTitle`: stored, not displayed.
- `set_editor_text`: composer text.
- `select`, `confirm`, `input`, `editor`: inline dialog dock.

Dialog responses go back with `Agent.RespondUI`. A dialog with a timeout is dismissed in the UI when the timeout expires. Events for a closed session are dropped.

Tests: `frontend/src/store/chat.test.ts`.

## Session search and command palette

`internal/sessions.Search` scans recent sessions and the active branch.

- It matches the title first.
- Sessions listed as larger than 2 MiB match by title only; the body search does not open them. For other sessions, the body search reads at most 2 MiB plus one byte to detect growth past the limit. If it reads the extra byte, it cannot confirm the active leaf and does not return a body match.
- It decodes a session only when its raw bytes can hold the query (`rawFilter`): the lower-cased query must occur in the session's bytes, lower-cased into a separate buffer. The decode reads the original bytes, so snippets keep their case. Lower-casing maps rune by rune, so a match in decoded text is a match in the raw bytes when every matched rune is written literally. The filter is therefore off for a query that holds `"`, `\`, a control character (JSON escapes them), or U+FFFD (invalid bytes and lone surrogate escapes decode to it), and a session with a real escape of any other character (`\/`, a `\uXXXX` escape from U+0020 that is not a surrogate, or an escaped surrogate pair; an escape is real after an odd number of backslashes) is decoded without the filter. For an ASCII query only A–Z are lower-cased, unless the session holds U+212A or U+0130, the only runes outside ASCII that lower-case to ASCII.
- Search checks the request context between phases and before returning results. While building the session list, it checks around directory reads, candidate file metadata reads, prefix scans, sorting, and each retained title lookup. It also checks before and after every title-tail read. An in-flight read can finish, including the single candidate-line read capped at 1 MiB. A canceled title upgrade leaves the cached prefix intact. Public `List` remains noncancelable.
- Body file reads check cancellation every 64 KiB or less. The decoder uses the same context at its read boundaries. `rawFilter` does not check cancellation internally. Once search detects cancellation, it returns the context error rather than partial results.
- Summary reads cache by path, cwd, mtime, and size.
- `List` filters sessions in `~/.brandy-agent/sessions/` by the header cwd. It does not scan terminal pi history.

`CommandPalette` debounces queries by 180 ms and merges command actions with session hits. Each search gets an `AbortController` (`Sessions.search.with({ signal })`, as `PiConfig.listModels`); a new query, closing the palette, or another workspace aborts it. The caller discards a result that arrives after the abort.

Tests: `internal/sessions/sessions_test.go`, `internal/sessions/search_test.go`, `frontend/src/components/CommandPalette.test.ts`.

## Settings and interface language

`internal/settings` stores versioned application settings in `~/.brandy-agent/settings.json`. See [Profile and data ownership](architecture.md#profile-and-data-ownership) for the initialization rule.

- `merge` fills missing values and migrates old files.
- Version 2 adds `sendOnEnter`; a version 1 file keeps Enter as the send key.
- `SetPreferences` validates ranges and language values.
- Version 8 adds `companionsMigrated`. An older file loads with it false, and its `companions` list is kept unchanged as the source for the one-time move to companion files (see [Companions](architecture.md#companions)). `Bootstrap` does not send the list to the page.
- `language` is `system` (the default), `en`, or `zh`. Version 7 adds `system`. Older files wrote `language` whether or not the user chose it, so `merge` keeps what they showed: `zh` stays `zh`; `en`, a missing value, or an invalid value becomes `en`. Only a new profile (no `settings.json`) or a user who picks System follows the operating system. In a version 7 file an invalid or missing value loads as `system`.
- macOS limit: mygo's `SetLocale` saves the tag into the app's own `AppleLanguages` defaults, which AppKit and WKWebView read only at launch, and `SetLanguages` does nothing on macOS. The bundle declares `CFBundleLocalizations` (`en`, `zh-Hans`, set in `mygo.config.ts` with `CFBundleDevelopmentRegion` `en`), so AppKit and WebKit's own strings (context menus, spellcheck, file dialogs, and the menu items AppKit adds itself: dictation, Emoji & Symbols, the Services submenu, full-screen and tab items) follow the app's language from the next launch after a change. Until then they keep the old language while the page, the menu bar, and the updater follow the new one; this holds both after a change in Settings and, in System mode, after the OS language changes. Declaring the languages also makes System Settings → General → Language & Region → Applications list brandy; brandy passes an explicit tag to `SetLocale` at every launch, so its own setting wins over a per-app choice made there. When the user never ordered languages in System Settings, mygo falls back to `NSLocale.preferredLanguages`, which includes brandy's saved tag, so System keeps its previous result.
- An older brandy reads `system` as invalid and shows English. If it then saves any setting, it writes `en` with version 7, so the System choice is lost and the newer app keeps `en` as an explicit choice.
- `internal/app/language.go` resolves System: it walks `mygo.App.PreferredLanguages()` (macOS System Settings order, Windows display languages, Linux `LANGUAGE` then `LC_ALL`/`LC_MESSAGES`/`LANG`) and the first English or Chinese tag decides. Every Chinese tag, Traditional included, gives Simplified Chinese; a list with neither gives English. Region and time zone are not read.
- `main.go` calls `mygo.App.SetLanguages("en", "zh-Hans")`, then `ApplyLanguage`, before `Run`. `ApplyLanguage` passes an explicit tag to `SetLocale`, so the native shell, the updater window, and the page's `mygo-runtime` `locale()` show the same language. It runs at launch and when the user saves a language, not on other saves; an OS language change applies at the next launch.
- Native menus: `menu.go` builds the menu bar. brandy's own labels come from `menuZh`, keyed by the English label, and the language is mygo's shown locale (`App.Locale()`, mapped with `SystemLanguage`), so they always agree with the role items. `WhenReady` installs the launch menu; `mygo.App.OnLocaleChanged` fires only when the shown locale changes later and rebuilds the menu with `SetMenu`, which also picks up the updater item's label. Role items (Edit, Window, Quit, Reload, zoom, full screen, About, Hide, Services) take their labels from mygo's zh-Hans catalog, imported in `main.go`, which also translates mygo's dialog buttons; mygo relabels them on a change. On macOS the Help menu is `RoleHelp`, so AppKit keeps its search field in both languages; on Windows and Linux it is a plain label. Accelerators do not depend on the language.
- `Bootstrap` sends `language` (the language shown) and `systemLanguage` (what System resolves to, for the Settings label); `settings.language` stays the stored preference. `renderRoot` applies the shell's `locale()` before the first render, so the splash is already in the right language, and `load()` applies `language` before `setBoot`.
- `App.tsx` applies `--code-font-size` and `--ui-scale` before paint.
- Code surfaces use `--code-font-size`; the body uses `--ui-scale`.
- The Settings dialog has General and Pi configuration tabs. The Pi tab renders `PiConfigPanel`; the launch review renders the same panel in `PiConfigDialog`.

The frontend dictionary is in `frontend/src/lib/i18n.ts`. `t()` is called during render and takes a `MessageKey`, so a string without a Chinese entry fails the type check. Values from pi or Go reach a key through a mapping table; an unknown value is shown as is.

Project names are the last segment of the project path, from `pathName()` in `frontend/src/lib/paths.ts`; Go sends only the path.

Tests: `internal/settings/settings_test.go`, `internal/app/language_test.go`, `internal/app/service_test.go`, `menu_test.go`, `frontend/src/app/App.locale.test.ts`, `frontend/src/lib/i18n.test.ts`, `frontend/src/lib/i18n-coverage.test.ts`, `frontend/src/lib/paths.test.ts`, `frontend/src/lib/format.test.ts`.

## Updates and release

The mygo updater window uses GitHub Releases. `scripts/release.sh` prepares the version, CHANGELOG, tag, release workflow, asset verification, and publication.

Release notes are the matching CHANGELOG section. The script extracts it to a temporary file for `gh release edit`.

See [Build, sign, and release](release.md).

## Where to add tests

Add a test when a change touches:

- Session parsing, limits, or cache behavior.
- Tool result pairing or transcript rendering.
- Approval, trust, or plan rules.
- File or path boundaries.
- MCP merge or write behavior.
- Store state that can lose user input or leak a process.
- Settings migration or validation.

See [Testing](testing.md) for commands and layers.
