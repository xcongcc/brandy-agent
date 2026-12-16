# UX and visual direction

[English](ux.md) | [简体中文](ux.zh.md)

brandy is a calm, fast, native-feeling coding agent. It is not an IDE and not a chat toy.

![brandy main window](../docs-user/public/images/chat.png)

## Principles

1. The work is the interface. The transcript, tool activity, and changes dominate. Chrome recedes.
2. One primary action per state: send, stop, answer, approve, or choose.
3. State is legible without opening a menu: project, session, model, mode, run state, and pending input.
4. No surprise interruptions. Streaming does not steal scroll. Dialogs queue. Approvals stay pending. Background completions notify instead of stealing focus.
5. Fast is a feature. No spinner for a local operation. Skeletons only for real waits. Transitions under 200 ms. No layout jump while text streams.
6. Native where it counts: traffic lights, menus, shortcuts, notifications, file dialogs, Trash, and window restore. Web only where it buys richness.
7. State limits honestly. TUI-only extension UI, unsigned builds, untested platforms, and heuristics are documented.

## Layout

```text
┌───────────────┬──────────────────────────────────────────────┬───────────────┐
│ sidebar       │ top bar: project / session / run state        │ right panel   │
│  new chat     │                                              │  Changes      │
│  projects     │  transcript (centered column, max 860 px)     │  Files        │
│   sessions    │                                              │  Plan         │
│  settings     │                                              │  Agents       │
│               │  interaction dock (question/approval)         │               │
│               │  composer (model, mode, context, send)        │               │
└───────────────┴──────────────────────────────────────────────┴───────────────┘
```

- Sidebar: 280 px, collapsible; it cannot be resized. A search field filters projects and chats; projects expand into their sessions as a tree.
- The project tree is a WAI-ARIA tree ("Projects and chats") with one tab stop: Tab enters at the last focused item, otherwise the open chat, otherwise the selected project. Up and Down move between visible items, Home and End go to the first and last, Right expands a project or moves to its first chat, Left collapses it or moves from a chat to its project, and Enter or Space opens the item (a project is also selected and expanded). Delete or Backspace on a chat opens the delete confirmation; that is the keyboard path to the trash button. When the deleted chat leaves the tree, focus moves to the item now in its place, else the one before it, else its project, never to the page. Down in the search field enters the tree. Every item is named by its title alone; the chevron, the trash button, the checkbox, and the meta text (time or run state) are hidden from the accessibility tree and are not tab stops. In selection mode the tree is multi-select, Space or Enter toggles a chat's checked state, and Delete does nothing. The focus ring is drawn on the item's own row, not around its children. Type-ahead is not supported.
- Panel docking follows the App root's own `clientWidth` in zoomed CSS px (`data-layout-stage`, `lib/panel-layout.ts`), which is the window width divided by the interface scale. Media queries ignore that zoom (P-076), so a large interface size overlays the panels the way a narrow window does. At a root width of 1100 px and below the right panel opens as a sheet, except when the root is wider than 900 px and the user has closed the sidebar. Closing the sidebar in that range docks the right panel; reopening it restores the sheet without closing the right panel; at 900 px and below the sidebar also opens over the transcript, with a scrim, and selecting a project, chat, or Settings closes it. Both panels have px widths, which the zoom scales in both engines, so the transcript keeps more than 620 px whenever only the sidebar docks and more than 460 px whenever both dock. Examples: a 960 px window docks both panels at UI 11 (582 px transcript with both open), docks the sidebar and overlays the right panel at UI 14, and overlays both at UI 16 and 22; a 1280 px window at UI 22 overlays both and leaves the transcript at 815 px.
- On launch, the sidebar is shown when the window is wide enough for it at the current interface size; otherwise it is hidden and opens over the transcript. When both panels overlay (root width 900 px and below), only one is open at a time: opening the right panel hides the sidebar, opening the sidebar closes the right panel, and narrowing the layout while both are open keeps only the right panel. A sidebar hidden this way, hidden at launch, or hidden after a choice in it stays hidden when the right panel closes; while the layout stays narrow it shows again only when the user opens it. When the layout widens until the sidebar docks, a sidebar hidden in any of these ways docks again; one the user closed (with Ctrl+B or ⌘B, the sidebar button, or by clicking outside it) stays closed. A sidebar that is already open stays open when the layout narrows.
- Right panel: 360 px, collapsible; it cannot be resized. As a sheet it is `min(380px, 100% - 64px)` of the App root. Changes first, then Files.
- Right panel header: designed to fit down to 280 px. Refresh and Close never shrink. The active tab keeps its label and truncates it on one line. When the tab row with every label shown does not fit, inactive tabs collapse to a compact icon and count. A hidden copy of the full row is measured with a `ResizeObserver`, so the rule follows the current language, counts, and width. Every tab keeps its label in its accessible name and tooltip. The tabs are a Base UI tablist (`ui/tabs.tsx`) with one tab stop on the selected tab: Left and Right move focus and loop, Home and End go to the ends, and Enter or Space selects; focus alone does not switch the tab. The body below the branch line is the tab panel, labelled by the selected tab. The 280 px floor is reachable only in the browser by overriding `--right-width`; the shipped app's panel is never narrower than 360 px. At that floor with two-digit counts, the active tab's label can shrink to nothing; the requirement there is no horizontal overflow, with Refresh and Close reachable.
- Top bar: the title (project > chat) is the only flexible item and truncates first; the buttons never shrink. The right group then collapses in two stages by the header's own `clientWidth` (CSS px), read in a `ResizeObserver` callback, because the interface size zooms the page and media queries ignore that zoom (P-076). Below 806 px the companion button shows only its icon. Below 658 px the Commands label becomes visually hidden, the shortcut hint (`⌘K` on macOS, `Ctrl+K` on Windows and Linux) and the Preview pill (browser preview only) hide, and the right padding and gaps tighten; the left padding, including the macOS traffic-light inset, never changes. The state label never collapses. Each threshold is the widest bar the previous stage needs with an empty title, plus 120 px for the title: WebKit at UI 11 with the Windows `Ctrl+K` hint is the widest case (686 px and 538 px in English with "Needs input" and a companion; 658 px and 510 px with `⌘K`; Chrome needs 575 px and 460 px), because WebKit does not zoom `rem` lengths. The fully collapsed bar needs at most 361 px (WebKit at UI 11; 300 px in Chrome). In the desktop window the header is at least 611 CSS px (a 960 px window at UI 22, where the sidebar overlays). The browser preview's design floor is a 344 px window at UI 14, which fits; smaller headers may overflow, which is not a defect. Chinese collapses at the same widths as English even though its labels are shorter; that keeps one pair of thresholds and no hidden measuring copy of the menu and companion button. Collapsed buttons keep their names in the accessible name and the tooltip.
- Chat column: max 860 px. Code and diff can use the full column.
- Empty home: product mark, open project, new chat, recent projects, and three concrete starters. No marketing copy.
- Composer sits at the bottom on a subtle surface. It is not a large card.
- Narrow windows and large interface sizes: the right panel becomes a sheet; the sidebar overlays.

## Visual system

Themes:

- Appearance has two independent choices: mode (System, Light, Dark) and palette.
- Four palettes ship: Amber (default), Graphite, Teal, and Ink.
- Amber keeps warm neutral surfaces with an amber brand accent. Graphite uses cool neutrals with a steel blue accent. Teal uses cool neutrals with a deep teal accent. Ink is neutral gray with a near-black accent.
- Each palette is tuned for light and dark separately. Palettes never invert, and switching one does not change layout.
- Primary actions use the primary surface (near-black in light mode, near-white in dark mode), not the brand color. The brand color marks identity, active state, and focus.
- Status colors (success, warning, danger) are independent of the palette.
- The palette is stored with the other settings. Existing users keep Amber after an upgrade.
- Mode and palette apply immediately and save in choice order independently. A failed save restores the last confirmed value if no newer choice has replaced it, and shows an error. A settings refresh adopts each appearance field only if it had no pending save or new choice from request start through response; other settings still refresh. Only the latest concurrent refresh can apply its result or error.

Type:

- System UI font on macOS; monospace for code.
- One scale: nano 10, micro 11, label 12, body 13.5, body-large 14, title 16, heading 20, display 30.
- Body line height is 1.7 and Markdown uses 1.72. Code size follows the code font size setting.
- Nano is only the compact context percentage badge. Other labels never drop below 11 px, and components do not use arbitrary font sizes.
- Settings can change code font size and interface scale.

Color:

- Palettes set raw values; components read only semantic names (canvas, surface, foreground, subtle, faint, control, brand).
- Contrast floors: body text 4.5:1, large text and icons 3:1. Control boundaries use the `control` token at 3:1.
- Light and dark are tuned separately, not inverted.
- No purple gradients and no glass everywhere.
- Layered neutrals with 1 px borders. Floating layers use one of three shadows: popover, dialog, or float.
- One scrim token backs every overlay. Tool cards use a quieter surface than messages. Secondary text is subtle; tertiary text is faint.

Density:

- Comfortable, not airy. Tool rows are compact and expand on demand.
- Code blocks and diffs use a separate font-size variable.

Motion:

- Fast 120 ms, base 160 ms, slow 200 ms, ease-out for panels and popovers.
- A blinking cursor while text streams. No bouncing.
- Streamed text is revealed a few characters per frame at about the speed it arrives, so a provider that sends large chunks does not make the reply jump. A burst is caught up in a few hundred milliseconds (about half a second for thousands of characters at once), and the rest appears at once when the text block ends (the reply finishes or a tool call follows). Tool cards, requests, and read-aloud do not wait for it (`lib/stream-reveal.ts`, ADR-036).
- While the reader follows the latest output, the transcript glides to new lines, one scroll step per frame, instead of jumping by a line. A gap taller than the transcript is closed at once (`lib/transcript-viewport.ts`).
- Respect `prefers-reduced-motion`. With it, streamed text shows as it arrives and following the latest output jumps.

Icons:

- Lucide. 16 px in rows, 18 px in toolbars. No emoji as UI icons.

## Components

- Base UI primitives with the shadcn-style component surface.
- Buttons come in primary, secondary, outline, ghost, brand, destructive, and quiet variants at xs to large sizes, plus icon sizes.
- Dialogs share one surface and header. Widths are 440, 600, 720, and 900 px; the body scrolls and the footer stays put.
- Fields share one control style with linked labels and a 3:1 boundary. Status pills, section labels, and keyboard keys are shared primitives, so state reads the same everywhere.
- Single-choice controls expose `aria-pressed`, except where a list marks the current item: the Settings section list uses `aria-current`, and the right panel uses tabs; inputs keep labels and placeholders distinct. A search field may use its prompt as both its label and its placeholder.
- Product surfaces stay bespoke: tool cards, diff view, approval dock, extension status rail, changes panel.
- Markdown uses Streamdown with code, math, CJK, and Mermaid plugins. Streamdown owns loading, errors, and controls. Code, diagrams, and tables have a single content border and compact, unboxed actions over the top-right corner instead of a separate row. They appear on hover or keyboard focus, stay visible on non-hover devices, and do not move or resize the content. It can temporarily cover that corner; the language label is truncated before it overlaps the buttons. Image download controls keep their own layout.
- Prompt, approval, and settings dialogs share one visual language.
- Right panel tabs: Changes, Files, Plan, Agents. Plan is a quiet checklist with completed items struck through and the active item marked "now". It reads pi todo state.
- MCP and worktree managers are dialogs, not new top-level pages. They show source (`user` / `project`) and put destructive actions behind confirmation.
- Per-file revert is a hover action with a danger confirmation. It is never the default action.
- Git needs project trust. In an untrusted repository, Changes and the worktree manager show the repository root (and its shared Git directory for a linked worktree or submodule) with a Review trust button; outside a repository they say "Not a git repository" with no button. Review trust opens the trust dialog even for a folder without pi resources; the dialog then says that trusting only lets brandy run Git. From the worktree manager the order is close → trust dialog → reopen, so two modals never stack, and the reopened manager reads trust and the list again. Files and search keep working before trust.

## Settings

- Settings uses a section list on the left. Each section renders alone; the body does not hold every control in one scroll.
- The search field matches section titles and setting names in the current language. The first match opens, so the reader does not switch sections or scroll to find a control.
- Dropdowns use the shared Base UI Select or Combobox surface. There are no native `<select>` elements. Combobox fields are searchable: opening selects the current label, and typing filters the list. Free-text fields with suggestions use `Autocomplete`: opening with the trigger or Down shows every suggestion, typing filters them, and Escape closes the list without clearing the field. There are no native `<datalist>` elements.
- When the default provider is Automatic, the model popup shows a provider list on the left. It filters the model list to one provider; the full model list never appears at once.
- Appearance and Notifications are separate sections. Provider sign-in lives in Models and providers, not a separate Providers page.
- A remote helper inside a form stays optional. "Fetch models" sits on the Models heading of the custom provider form: while it runs, the heading shows "Fetching models…" and Cancel fetch; a result opens a searchable multi-select whose checks add or remove model rows in the draft, and a count line ("n models found · m added") is the live status. Each option's detail shows the name and what the provider declares ("128K context · 8K output · reasoning · images", or "Needs manual check"). "Add all (N)" sits above the picker and is not preselected; when the 500-model cap cuts it, or the draft is already full, a warning line says how many were added and skipped (also "Added 0 models"). A row added from the list shows a warning "Needs manual check" pill with each reason inline. Empty context and max output fields the provider did not declare show the placeholder "Not declared" with the accessible description "Not declared by the provider; pi uses its default"; one summary line under the fetch area counts those rows instead of a sentence per row. Every failure, an empty list, or an unsupported API type is a warning-toned note with the reason, the provider's own message when there is one, and "You can still add models by hand"; Add model stays below the rows. Changing the base URL, key, or API type drops the list at once. Nothing is saved until Save provider. When the button cannot run (no base URL, a save in progress), it keeps focus and its tooltip says why (`aria-disabled`, not `disabled`).
- A model row in the custom provider form shows an Image input checkbox next to Reasoning, then Thinking levels below it, closed by default; its summary lists the levels pi will offer. Image input on writes `["text", "image"]`; off keeps `text`, and a row whose loaded input had no image returns to that value when turned on and off again. Each of off–high has pi default, Hidden, or Custom value; off's Hidden reads "Can't turn off", with a note that thinking can't be turned off for the model. xhigh and max are Off or On. Custom value and On show a text field for the value sent to the provider; an edited empty, over-long, or control-character value shows an inline error and disables Save provider, while a value already in models.json does not. A note warns when every level is hidden. With Reasoning off the editor is hidden and a note says an existing map is kept. Sampling parameters show read-only with "Edit models.json to change it".

## Transcript

- Messages use a readable column. User messages are muted bubbles; assistant messages are open text.
- Each message is an `article` named by a visually hidden level-2 heading with its author and time ("You, 09:30", "pi, 09:31"; the time is left out when the entry has none), so a screen reader tells the user's messages from pi's and moves between messages by heading. The heading is not selectable, so copied chat text does not include it. Tool rows between messages are cards, not articles.
- The message list is a focusable region named "Messages" (`tabIndex={0}`), so the keyboard scrolls it with the arrows, Page Up, Page Down, Home, and End; its focus ring is drawn inside the pane. Tab from it enters the rendered messages. A row that holds focus stays mounted when it scrolls out of the virtual window, so focus on its Copy or Fork button is not lost (P-095). The row is found by its item id when the rows shift.
- Tool calls appear as compact single-line cards. Output is hidden until the card is expanded; diff, images, and arguments appear there too. Long output (more than 900 characters or 12 lines) starts at 12rem with a fade and a Show all control; Show less collapses it. Show all expands to at most 70% of the transcript's visible height, never less than the collapsed 12rem, and longer output scrolls inside the card. The cap follows the transcript, not the window, so the card header and some surrounding context stay on screen at every interface size; only in a transcript shorter than about 17rem does the 12rem floor take over, as it already does for the collapsed output. The content is never truncated. The header of a card with a body is a button with `aria-expanded` and `aria-controls`; a card with nothing to expand has a plain header and is not a tab stop. The status icon carries visually hidden, unselectable text (Running, Failed, Completed), so a failed call does not read like a finished one. A call without a result in a message that was stopped or failed shows Stopped instead of the spinner. Show all and Show less expose `aria-expanded`.
- Thinking blocks are collapsed and quiet; the title shows the approximate assistant message duration. Intermediate text that belongs to a tool step folds into the thinking row, so the last answer reads alone. A stopped run shows the stop reason.
- Question cards page one question at a time when the tool asks more than one.
- Message footers show local time. In an assistant footer the time comes first, so the hidden Copy and usage details, which keep their width, sit to its right instead of leaving a gap before it. Footer actions and the assistant model, token, cost, and duration details appear when the pointer is over the message or focus is inside it, so Tab reaches them. Both roles have Copy, with a toast for success and failure: a user message copies its text, an assistant message the Markdown source of its answer. The buttons show "Copy" and are named "Copy message" and "Copy reply", so the button list tells them apart and the name still contains the visible label. A streaming message and one folded into tool steps have no Copy.
- Compaction and branch summaries appear as separators, not messages. A message pi removed from the model context keeps its place with a muted "Removed from context" mark; a failed reply pi removed folds into one muted line that opens to the error. Delete in a message footer asks for confirmation, then folds the deleted messages into one muted "N messages deleted" line that opens to them, with Undo until the next message is sent; focus moves to the composer. A message a compaction summarized has Delete disabled, with a tooltip that says why. A slim shows as a separator "Context slimmed" with the counts, pi's token estimate, and the turns kept.
- While pi compacts, the row above the composer says why: as requested, the context reached the compaction threshold (pi's own limit or the share set in Settings → Sessions), or the last request did not fit and pi will try again. A message sent while pi refuses prompts (a requested or threshold compaction between runs) is held instead of failing with pi's error: the composer turns read only, so the message cannot change after Send, its hint reads "Sends after the compaction · Esc cancels", and the Send button becomes a cancel button ("Cancel sending"). It goes when the compaction ends. Esc or the cancel button ends the hold and leaves the message in the composer, editable and unsent. When the cancel button leaves while it holds focus (cancelled, or the message sent), focus returns to the composer. A prompt that reached pi just after such a compaction began, which pi refuses, is held the same way, and goes again at once if that compaction has already ended. A message sent while the session tree moves to another point is held the same way, with the hint "Sends after moving in the session tree · Esc cancels". While a message is held, Attach is disabled and a pasted or dropped file is refused with the notice "The message is waiting to send. Press Esc to change it, then attach.", so the message sent is the one shown.
- The code block, table, image, and Mermaid controls from streamdown take their labels from `t()` (`translations` in `Markdown.tsx`), so "Copy code" and "Download file" follow the app language.
- The scroll position is respected. New tokens do not pull a reader who scrolled up. A "scroll to latest" button appears when needed.
- Long sessions use TanStack Virtual. Rows measure themselves.
- Find in chat (`⌘F`, Session menu, command palette) is a bar at the top right of the transcript: a search field, a counter, previous and next, and close, each button named and with a tooltip. It searches the whole session's data, not the rendered rows, so results outside the rendered window count. The counter ("2 of 5") counts messages and is plain text; a visually hidden live region announces the result after Enter, Shift+Enter, or a button, and once typing pauses, not on every keystroke. Enter and Shift+Enter move between messages and wrap, and an IME Enter does not move. The current message gets a `brand-soft` background; its first visible occurrence is scrolled into view, including inside a code block, table, or wide line that scrolls on its own, and every occurrence in the rendered rows is highlighted. Going to a result leaves follow mode. Esc in the bar closes it, returns focus, and does not stop the run.
- Previous reply and Next reply (`⌘[`, `⌘]`, Session menu, command palette) move the view to where a reply starts: the first assistant or tool row after a user message or an approved plan (`lib/reply-jump.ts`). Compaction marks, notes, and folded deleted messages do not split a reply. User messages are not stops: the prompt sits right above its reply, and stopping at both would double the presses for each turn. Previous goes to the start of the reply the top of the view is in, then to earlier ones; with no reply above and an earlier page not loaded, it loads that page and reads "Loading earlier messages…". Moving to a reply leaves follow mode through `reveal()`. Next past the last reply, or to a reply in the last screen that cannot reach the top, returns to the latest output and follows it; at the bottom it does nothing. The jump is instant, like find and Home/End: a smooth scroll over rows with estimated heights lands short, and an instant jump needs no reduced-motion variant. A target outside the virtual window is reached with `scrollToIndex`. Focus moves to the reply row (`tabIndex={-1}`, ring drawn inside) only when it was in the message list or nowhere; from the composer or anywhere else it stays, so the keys never take the caret. `SessionAnnouncer` reads "Reply 3 of 12" (counting loaded replies), "No earlier replies", "No later replies", or "Showing the latest messages". A modal dialog blocks the jump, as it blocks find. The palette runs Previous reply, Next reply, and Find in chat… only after it has closed and returned focus (`afterClose` in `CommandPalette.tsx`), so its rows behave like the shortcuts: a dialog under the palette still blocks them, and focus that was in the message list moves to the reply.

![Diff and changes panel](../docs-user/public/images/diff.png)

## Composer

- The composer shows the model, thinking level, plan mode, permission mode, context usage, and send/stop action. Click the context percentage to open a panel with the exact used and total tokens, an estimated split by system prompt, tools, skills, project context, and messages, the free space, a Compact context action, and quieter Compact with focus… and Slim context… actions under it. The percentage uses the 10 px nano badge and gains a surface and border on hover. Category values are estimates.
- Attachments and file suggestions appear above the input, not in a separate page.
- The send key follows the setting: Enter sends, or Enter adds a line and `⌘Enter` (`Ctrl+Enter` on Windows and Linux) sends.
- The permission chip sits after Plan and shows the session's mode. Default (shield with a check) and Auto (half-filled shield) are bare shields at every width, with the mode name in their `aria-label` and tooltip; Full access is a warning-toned shield with its name, which drops to the icon at stage 2. Auto stays icon-only like Default because it still asks before risky calls; only the mode that never asks is named in the toolbar, so the measured thresholds below are unchanged. Clicking it opens a menu with the three modes and a one-line description each. Choosing Full access opens a confirmation with the risks (no prompts for shell, edits, or credential reads; plan mode and trust unchanged; not a sandbox); Cancel keeps the mode, and Default and Auto apply at once. On the empty composer the chip holds the mode for the chat the first message starts. While built-in approvals are off it is a crossed-out shield named Approvals off or Other guard in its `aria-label` and tooltip; it cannot open, and the tooltip points to Settings → Approvals. While a new chat starts, the chip shows the mode the chat was started with until the bridge reports it.
- The toolbar drops items by the composer's own `clientWidth` (P-076): the send hint hides below 784 px with Full access and below 711 px otherwise; below 580 px the thinking level hides and the Plan button and Full access chip show only their icons, each with its name as `aria-label`. Each threshold is the widest toolbar the previous stage needs with the model label at 96 px, measured in WebKit at UI 11 in English with the thinking level "minimal" and Plan on: 784 px with the chip at "Full access" and 711 px with the Default shield, both with "Enter sends · Shift+Enter newline", the longest hint, and 580 px without a hint and with "Full access" (Chrome needs 706 px, 636 px, and 513 px).
- Failed sends restore the draft and attachments.

## Interaction dock

- Approval and extension dialogs appear above the composer. They do not cover the transcript.
- Plan approval card: when plan mode is on and the bridge offers a finished plan reply, a card in the same slot and shell as the dialog dock reads "Plan ready" with Approve and start (primary), Keep planning (moves focus to the composer, where feedback revises the plan), and Exit plan mode. A pending dialog always takes the slot; the card is also hidden while the session runs, queues, retries, or compacts. It is a region named by its title and takes no focus when it appears; the session announcer (below) reads "Plan ready". While the approval is sent, every button is disabled and the primary reads Starting…; a failed request shows an error toast and keeps focus on the button. When the card leaves while it holds focus (the plan was approved, or plan mode was exited), focus moves to the composer. There is no shortcut for Approve. An approved plan shows a "Plan approved. Starting." separator in the transcript.
- Plan review: Edit plan… (after the primary on the card, shown once the plan's text is loaded) opens a 900 px dialog titled "Review the plan" with the plan's Markdown in a monospace field (focused through `initialFocus`), Notes for the implementation, and Model for the implementation, a searchable combobox of the session's models set to the current one. The footer holds a hint and Cancel and Approve and start. Enter is a new line in both fields; there is no approve shortcut. Approve is disabled, with the hint saying why, while the plan field is blank or the plan is no longer offered (a run, a request, a queue); the draft is kept. While the approval is sent, the fields are read only, the buttons are disabled, the primary reads Starting…, and Esc does nothing; a failure (a model pi cannot switch to) shows an error toast and keeps the dialog and the draft. Esc or Cancel closes it and returns focus to Edit plan…; the draft stays while the same plan is offered, and each chat keeps its own. The model hint says that another model also becomes the default for new chats. After approval focus moves to the composer. The transcript shows the notes under the approval separator and an Edited plan line that opens to the approved text; Find in chat matches the notes, not the folded plan.
- An approval request shows "Allow <tool>?", the command or path in a mono block, every reason as a translated line, and in Auto the floor line ("Auto always asks before …", warning tone) or the AI check's note with the model's reason quoted as data. The options are translated labels for the protocol values Allow once, Allow for this session, and Deny; there is no free-text field. A select without the approval marker keeps the ordinary question layout.
- A tool call the AI check approved shows an Auto-approved badge (half-filled shield, label, truncated reason) beside the card header, outside its toggle button; the tooltip has the full reason and the model, or says the same call was approved earlier in the session.
- The dock shows one request at a time. The rest queue.
- A timeout dismisses the dock; pi resolves the request on its side.
- A request is a region named by its heading ("Approval needed", "Choose an answer", "Edit text", or "Input needed") and described by its question, target, and reasons. The options form a group named by the question; the ordinal digits beside them are hidden from screen readers and are not shortcuts.
- Focus when a request appears: it moves to the request itself (or the field of a text request) when focus is nowhere, already in the dock, or in the composer only because the dock moved it there after the previous answer and the user has neither typed nor moved since. Otherwise focus stays where the user is working, so a request that arrives while the user types does not take the keystrokes. Focus never lands on an option, so a pending Enter or Space cannot approve. A request that arrives while a modal dialog (the command palette, for example) holds focus takes focus when that dialog closes, unless the dialog returned focus to its opener, such as the composer.
- After an answer, a cancel, or a timeout that leaves while the request holds focus, focus moves to the next queued request or to the composer. The error fallback's Cancel request does the same.
- `Esc` inside the dock moves focus to the composer without answering; the request stays pending (principle 4). pi's terminal UI treats Esc as cancel; brandy differs on purpose, because an answer, even Deny, should be a deliberate choice. Esc in the dock never stops the run.

## Status and notifications

- Extension statuses appear above the composer. brandy caps them at six and strips ANSI. They form a list labelled Extension status. Each long status is truncated; the pill is a Tab stop whose tooltip shows the source extension and the full text, and its accessible name is "source: full text". Status changes are not announced, because extension statuses change often.
- Queued messages and pi's automatic retry share one region above the composer, below the extension statuses. The queue is a list labelled Queued messages; each row has a Queued or After this run pill and the text truncated to one line, as a Tab stop whose tooltip shows the full text. One Edit queued messages button takes all of them back, because pi cannot remove one; focus then moves to the composer. The retry row announces only "Retrying n of m" (`role="status"`); the countdown and the error beside it are not live, so the countdown is not read every second. Stop retrying shows only during the countdown, because pi cannot cancel an attempt that is running, and is disabled while the cancel is pending. A render error shows the inline fallback, and the composer keeps working.
- Widgets are off by default. When they are on, the widgets toggle reports `aria-expanded` and points to the open panel.
- Background task completion appears as a compact transcript notice with its status and error.
- Background completion sends a system notification only when brandy is not in the foreground.
- Toasts report short successes and errors. They do not replace an error banner in the session.

## Empty and error states

- The empty page explains what brandy is and offers three concrete starts.
- A missing pi shows a banner with Locate pi and Install guide.
- No model shows a banner with Connect.
- Manual compaction has two paths. Compact context (menu, `⌘⇧C`, palette, session actions, context panel, error banner) compacts at once with no dialog, so the common case stays one step. Compact with focus… (menu, palette, session actions, context panel) opens a small dialog with one multi-line field; it is not offered in the error banner, where the user wants the chat back quickly. Compact is disabled while the field is blank (the hint then says "Enter a focus to compact with it."), over 4,000 characters (the hint then shows the count in the danger tone and the field is `aria-invalid`), or while pi already compacts. The dialog closes as soon as the compaction starts; the compaction row, the announcer, and the toast report it, as for the one-step path. Focus returns to the control that opened the dialog. The menu item lost its ellipsis ("Compact Context"), since only the focus path asks for more input.
- A session error shows a banner with the message. An error from a reply or a compaction offers Compact context, where compacting can help, and Dismiss, which hides the banner and keeps the chat; it says what to do next for pi's compaction outcomes. Other errors, and any error once pi has exited, offer Close, which closes the session. Focus never falls to `body` from the banner: Compact context moves it to the composer before the button is disabled for the compaction, and Dismiss, or an error cleared while the banner holds focus, returns it to the composer.
- A custom model row without a context window says that pi assumes 128,000 tokens and that a smaller real limit makes automatic compaction start too late.
- An exited session stays visible with its last content.
- A render error replaces only the failing region (see [architecture](architecture.md#render-errors)). The fallback says what could not be shown and offers a way back; render errors never use toasts.
  - Retry (most regions): "Could not display this message" or "This part of the window hit an error." with Try again and Copy details. A Markdown block falls back to its plain text. The approval dock adds Cancel request.
  - Restart (the root, or a region that fails again right after Try again): "brandy hit an interface error" with Try again (keeps drafts and running chats), Reload window, and Copy details.
  - Config (Settings, pi configuration, MCP, model picker): says a settings file may hold a value brandy cannot show; Try again and Copy details. Copy details includes the settings and data paths.

## Focus and announcements

- Never move focus to a button that approves, answers, or runs something. A surface that takes focus focuses itself (`tabIndex={-1}`) or a text field.
- When a surface that holds focus leaves (a request, the plan card, a panel), focus moves to a defined place instead of falling to the page: the next request, the composer, or the panel's top-bar toggle (`lib/focus-return.ts`). Fork from here moves focus to the composer of the new session. Explicitly creating a chat (including a companion) or selecting a chat in the sidebar, including the current chat, focuses its enabled composer at the end of the draft. A loading session waits for its live key. A failed or canceled start, another focus choice, or an interaction that owns focus cancels the handoff; background updates and automatic restore do not initiate it.
- A panel that opens over the transcript focuses its current item: the open chat in the sidebar, the selected tab in the right panel. Closing it with focus inside, or clicking the scrim, returns focus to its top-bar toggle; a choice in the overlay sidebar that closes it moves focus to the composer. For an explicit chat choice, the toggle is the fallback while the composer is unavailable or the handoff is canceled. A docked panel does not move focus when it opens.
- A dialog focuses its first field through `initialFocus`, not `autoFocus`, so Esc returns focus to the control that opened it (P-092).
- One polite status region, `SessionAnnouncer`, announces the active session: a new request ("Approval needed: Allow bash?", or the request's heading and question), "Plan ready", the start of a compaction with its reason ("The context reached the compaction threshold; pi is compacting it"; the compaction row above the composer is not live), and the end of a run ("Response finished", or "Run failed" when the session reports an error). The run end comes from the session's streaming state going from on to off in the same chat; opening or switching chats announces nothing, and streaming text is never live. Each announcement clears the region and then sets it, so a repeated message is read again, and messages in the same frame are joined.

## Keyboard

On Windows and Linux the app shows `Ctrl` for `⌘` and `Shift` for `⇧` (`lib/platform.ts`). It matches the same way: `⌘` is Command only on macOS, where Ctrl+B, Ctrl+F, Ctrl+K, and the other Ctrl+letter keys stay text editing in fields, and extra modifiers such as AltGr do not fire a shortcut (`matchesShortcut`, P-091).

- `⌘K` command palette. It is a Base UI autocomplete held open inline: the field is a combobox, the rows are options in labelled groups, and Up and Down move the highlight (`aria-activedescendant`) in the order the rows are shown; rows are not tab stops. The result count is announced once typing pauses, and "Nothing found." when nothing matches. One Esc closes the palette and returns focus to its opener; an IME Enter does not run a row.
- `⌘N`, `⌘O`, `⌘W`, `⌘,`.
- `⌘B` sidebar, `⌘⇧G` right panel.
- `⌘⇧T` session tree, `⌘⇧C` compact, `⌘⇧M` model.
- Slim context… (menu, palette, session actions, context panel) opens a small dialog: a "Keep intact" select (the last turn, or the last 2, 3, 5, or 10 turns; 2 by default) with focus, a preview box that says what would be taken out and about how many tokens, and a note that the model sees the placeholders from the next message and that the slim cannot be undone on this branch. Slim is disabled while the preview is empty or missing and while pi runs (the note then says to wait). The dialog closes on Slim; the transcript row reports the result, and a refusal arrives as a notice. It keeps the chat it was opened for.
- Compact with focus… has no shortcut: `⌘⇧C` stays the one-step compaction, and a `Ctrl+Alt` combination would be AltGr on Windows keyboards that type characters with it. In its dialog `⌘Enter` compacts and Enter is a new line, since a focus can span lines.
- `⌘F` find in chat; Enter and Shift+Enter move between results, Esc closes.
- `⌘[` and `⌘]` previous and next reply (see Transcript). Brackets have no text-editing meaning in a field on any platform. `⌘↑`/`⌘↓` move to the start and end of the text on macOS, and a native menu accelerator takes the key before the field does; `⌥↑`/`⌥↓` move by paragraph on macOS; `Ctrl+Alt` arrows switch workspaces on Linux desktops. Where the bracket key types another character, the physical key matches (`e.code`); where it is a dead key (French AZERTY), use the menu or the palette. The page falls back to the physical key only for a non-ASCII character: on a German layout the bracket-left key types Ü and matches, but the bracket-right key types `+` and does not. On Windows the native menu accelerators match the US key codes `VK_OEM_4` and `VK_OEM_6`, which a German layout puts on ß and ´, so `Ctrl+ß` and `Ctrl+´` fire Previous and Next reply there.
- `Esc` stops a run when no dialog is open and focus is not in the find bar, after moving the queued messages back to the composer. In the interaction dock, Esc moves focus to the composer and leaves the request pending.

The full list is in the [keyboard shortcuts guide](../docs-user/en/guide/shortcuts.md).

## Tone

- Plain and factual. No hype and no exclamation marks.
- Say what happened and what to do next.
- State limits. Do not hide an unsupported TUI feature or an unsigned build.

## Related

- [Design system](design-system.md)
- [Feature implementation](features.md)
- [Testing](testing.md)
