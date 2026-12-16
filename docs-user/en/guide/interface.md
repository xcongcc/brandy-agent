# Window and interface

The brandy window has five areas: the sidebar, the top bar, the transcript, the composer, and the right panel.


## Sidebar

The sidebar is on the left. You can hide it.

- The top has the brandy name and the New chat button.
- **Companions** starts chats using saved role prompts. See [Chat with a companion](/guide/sessions#chat-with-a-companion).
- The search field filters projects and their chats. Clearing it restores the tree.
- Projects lists recent projects as expandable nodes. Click a project name to switch workspace; hover over the project to reveal the arrow in the folder icon’s position. Click it to show or hide its chats.
- Each project shows its open and recent chats. Click a chat to resume it.
- Select chats in the Projects header turns chat rows into checkboxes for bulk deletion.
- The bottom has Settings and the current pi version.

Press `⌘B` (`Ctrl+B` on Windows and Linux) to show or hide the sidebar.

On launch, the sidebar is shown when the window is wide enough for it at the current interface size; otherwise it is hidden. In a narrow window or at a large interface size, the sidebar and the right panel open over the transcript; click outside them to close them.

### Panel widths

Drag the inner edge of the sidebar or the right panel to change its width. The sidebar can be 220 to 440 px wide (280 by default) and the right panel 280 to 640 px (360 by default), in interface px, which the interface size scales. With the keyboard, press Tab until the edge (Resize sidebar or Resize right panel) has focus, then:

- Left and Right move the edge.
- Home and End make the panel as narrow or as wide as it can be.
- Enter restores the default width. A double-click on the edge does the same.
- Escape while dragging puts the edge back.

A panel can be widened only as far as the window keeps room for the transcript beside it, so dragging or the arrow keys never make a panel cover the transcript; restoring the default width can, when the default is wider and the window is narrow. A wider panel needs a wider window to stay beside the transcript: if you make the window narrower later, a wide panel opens over the transcript sooner. The widths are saved in `settings.json` and remain after a restart. A panel that opens over the transcript has no resize edge.

## Top bar

The top bar shows the current location and state.

- The left side shows "project > session".
- The Ready, Working, Needs input, Error, and Sleeping labels show the session state.
- The Commands button opens the command palette. You can also press `⌘K` (`Ctrl+K` on Windows and Linux); the button shows the shortcut for your system.
- For a companion chat, a companion button shows the companion name. Click it to edit the companion.
- The button on the right shows or hides the right panel. The shortcut is `⌘⇧G` (`Ctrl+Shift+G` on Windows and Linux).
- In a narrow window or at a large interface size, the session title shortens first. Then the companion button and the Commands button show only their icons; hover over or focus a button to see its name.

A running session keeps the Working label. A session that waits for an approval shows Needs input.

## Transcript

The transcript shows the current session.

- User messages appear as bubbles.
- Assistant messages support Markdown, tables, code blocks, math, and Mermaid diagrams. Hover over a code block, diagram, or table, or move focus into it with Tab, to reveal its actions at the top right. Move the pointer and focus away to read the full content. On devices without hover, the actions stay visible.
- Thinking blocks are collapsed by default. Click the title to expand one. The
  title shows an approximate duration. Intermediate text that belongs to a tool
  step is inside that thinking block.
- Tool calls appear as single-line cards. Output stays hidden until you click a
  card title. The expanded card shows arguments, output, diffs, and images. Long
  output starts with a fixed height and a Show all button; use Show less to
  collapse it. Show all expands the output to at most about 70% of the
  conversation area; longer output scrolls inside the card.
- A question card with several questions shows one at a time. Use the previous
  and next buttons to move between them.
- Each message shows its local time. Hover an assistant message, or move focus into
  it with Tab, to see its model, token count, cost, and duration. A stopped run
  shows the stop reason.
- Hover a message or press Tab to reach its Copy button. A user message copies its
  text; an assistant message copies the Markdown source of its answer. Copy
  appears after a reply finishes, and not on a message whose text is folded into
  a thinking block. A notice confirms the copy or says the clipboard could not be
  used.
- Context compaction, branch summaries, extension messages, and background task
  notices appear as separators.
- You can select and copy text while a reply is streaming. Automatic scrolling pauses until you release the mouse and clear the selection. The reply keeps streaming.
- When you scroll away from the bottom, new messages do not pull you back. Click the down button at the bottom to return to the latest message.
- Press `⌘[` and `⌘]` (`Ctrl+[` and `Ctrl+]` on Windows and Linux) to move to the previous or next reply. See [Move between replies](#move-between-replies).

Long sessions use a virtual list. brandy renders only the messages near the visible area.

With a screen reader, each message is announced with its author and time ("You, 09:30" or "pi, 09:31"), and you can move between messages by heading. Press Tab to reach the message list, then scroll it with the arrow keys, Page Up, Page Down, Home, and End. The Copy buttons are read as "Copy message" and "Copy reply", and a tool card reads its status (Running, Failed, or Completed) and whether it is expanded. A tool call that was cut off when you stopped the reply shows Stopped.

### Read a reply aloud

With **Read replies aloud** turned on in [Settings → Voice](/guide/settings#voice), each finished reply has a **Read aloud** button beside Copy.

- Click it to hear the reply. The button shows a spinner while the speech service prepares the audio, then a stop square. Click it again to stop.
- brandy reads the reply's text. It leaves out code blocks, images, and link addresses.
- One reply is read at a time. Reading another reply stops the first. Opening another session stops it too.
- Stopping and reading the same reply again does not ask the service again for the parts you already heard, until you read another reply or open another session. The audio is kept in memory only. On a service that reads a whole reply as one voice session, to keep its intonation across the parts, a reply you stopped partway is requested again from the start; one read to the end is still replayed as it is.
- If the service fails, a notice says why. brandy does not retry.

To have replies read without clicking, turn on **Auto read** in the composer. The switch appears once Read replies aloud is on.

- It reads what pi writes in answer to each message you send while it is on, as it is written, a sentence at a time. Replies that were already there are not read, and neither is anything when you open a session.
- When pi uses tools on the way, the short remarks before each step are read too, then the final reply.
- If you stop the reply, or it fails, the reading stops with it.
- Sending another message moves the reading on to the new reply.
- Only the session you are looking at is read. Switching to another session stops it.
- Turn the switch off to stop. It is off again each time you start brandy.

The speech service may charge for each reply it reads.

### Move between replies

Press `⌘[` for the previous reply and `⌘]` for the next one (`Ctrl+[` and `Ctrl+]` on Windows and Linux). They are also in the Session menu and the command palette.

- The view moves to where a reply starts: pi's first message or tool call after your message. Your own messages are not stops; each one sits just above the reply it starts. A reply that continues after a context compaction is one stop.
- Previous goes to the start of the reply the top of the view is in, then to the one before. Before the first loaded reply, it loads earlier messages; press it again to continue.
- Moving up stops following new output, so a running reply does not pull the view away. Next past the last reply returns to the latest message and follows new output again.
- The view jumps without animation.
- If you are typing in the composer, focus stays there. If focus is in the message list, it moves to the reply, so Tab continues from there. A screen reader announces "Reply 3 of 12", counting the loaded replies.

### Find in chat

Press `⌘F` (`Ctrl+F` on Windows and Linux), choose Session → Find in Chat… in the menu, or run Find in chat… from the command palette. A find bar opens at the top right of the conversation.

- Search ignores case and covers all loaded messages, including those outside the visible area. To search messages that have not yet been loaded, click **Load earlier**.
- It searches what a message shows without expanding anything: user messages, assistant answers, branch summaries, and extension messages. Thinking blocks, text folded into a thinking block, and tool calls with their output are not searched.
- Assistant answers are searched as their Markdown source. A word inside formatting such as `**bold**` is found; a search for Markdown syntax can find a message that shows no highlighted text.
- The counter reads "2 of 5": the result is counted per message. Enter goes to the next message with a result and Shift+Enter to the previous one; both wrap around. The current message gets a tinted background, its first occurrence is scrolled into view (also inside a code block or table that scrolls on its own), and the other occurrences in the visible messages are highlighted.
- When you type, the first result at or below the top of the view is selected.
- Going to a result stops following new output, so a running reply does not pull the view away. New results are counted as the reply streams. Click the down button to return to the latest message.
- Esc closes the find bar and returns focus to where it was; it does not stop a running reply. `⌘F` again selects the search text.

## Composer

The composer is at the bottom. It sends messages, adds files, and selects the model.

See [Composer](/guide/composer) for the full use.

## Right panel

The right panel is hidden by default. Click the button at the right of the top bar, or press `⌘⇧G` (`Ctrl+Shift+G` on Windows and Linux).

The right panel has four tabs:

| Tab | Content |
|---|---|
| Changes | Git branch, file status, diff, revert, staging, and commit |
| Files | Project files and read-only preview |
| Plan | pi todos and progress |
| Agents | Subagent activity |

When the panel is narrow, tabs other than the current one show only their icon and count. Hover over a tab or move focus to it to see its name.

See [Changes and files](/guide/changes) for the full use.

## Inline dialogs

Approvals and extension dialogs appear above the composer. They do not cover the transcript.

- An approval dialog shows the tool name, command or path, risk reason, and options.
- An extension dialog supports select, confirm, input, and multiline edit.
- brandy shows one dialog at a time. Click the close button at the top right to cancel a request. Queued requests appear after the current one.
- Screen readers announce a new request, "Plan ready", and the end of a reply ("Response finished" or "Run failed") in the open chat. A new request takes focus only when you are not typing elsewhere; see [Inline dialogs](./shortcuts.md#inline-dialogs) for the keys.

## Quit guard

If sessions are running, brandy asks before you quit or close the last window.

- Cancel keeps the app and the window open, with the sessions still running.
- Quit and stop stops all pi processes.

Session files stay on disk and can be resumed later.

## Menus

The menu bar provides common actions:

- File: New chat, Open project, Close session, Settings.
- View: Command palette, sidebar, right panel, reload, developer tools, zoom, full screen.
- Session: Find in chat, Previous reply, Next reply, Stop run, Compact context, Compact with focus, Slim context, Session tree, Model & thinking, Rename, Export as HTML, Reveal session file.
- Help: Check for updates, pi documentation, mygo documentation.

Windows and Linux use a window menu with the same text. The menu bar follows the interface language. On macOS, menu items macOS adds itself (dictation, emoji, Services) switch the next time brandy starts.

## Next

- [Projects](/guide/projects): manage projects and the recent list.
- [Sessions](/guide/sessions): create and manage sessions.
- [Composer](/guide/composer): send messages, add files, and select a model.
