# Sessions

A session is a pi session file. brandy does not keep a separate session database.

One project can have many sessions. Each open session has its own pi process and does not block the others.

## Create a session

Use one of these methods:

1. Click New chat in the sidebar.
2. Press `⌘N` (`Ctrl+N` on Windows and Linux).
3. Select File > New chat from the menu.

Open a project first. If the project needs trust, brandy shows the trust dialog first.

After creation, the pi process starts in the background. The transcript shows "Starting pi…" until pi is ready, then shows Ready.

A new session uses pi’s personal configuration in the brandy profile. A trusted project can still override startup defaults, such as the default model. You can change the model at any time.

## Chat with a companion

A companion stores a role prompt you can reuse across projects.

1. Click `+` next to **Companions** in the sidebar. Enter a name and a role prompt, then click **Save**.
2. Click the companion to start a new chat in the current project. If no project is open, choose one first. brandy does not send a message automatically. The model, project trust, and approval settings stay the same as in a regular chat.
3. To change the role prompt, right-click the companion and choose **Edit companion**, or click the companion button in the chat's top bar. Changes take effect when a chat with that companion next starts a run.

To set an avatar, click **Choose avatar…** in the companion editor and select a local PNG, JPEG, or WebP image up to 8 MB. The preview shows the square crop. Click **Save** to apply it, or **Remove avatar** to go back to the first character of the companion’s name.

Click the **Companions** heading to switch between the full list and compact icons. Companion chats stay in their project's session list alongside regular chats. Deleting a companion leaves its chats in place; they stop using its role prompt on the next run.

The role prompt is saved locally in brandy settings and sent to the model as system context, not as a chat message. The pi session file records the companion ID, not the role prompt. Outside brandy, pi does not load companion prompts.

## Resume a session

The project tree in the sidebar shows open and recent sessions for each project. Hover over a project to reveal the arrow in the folder icon’s position, then click it to expand or collapse the list. Click a chat to resume it.

pi saves brandy sessions as JSONL under `~/.brandy-agent/sessions/`. The session list reads only that history; it does not import sessions from another profile.

brandy first reads the session JSONL file and shows the history. The pi process then starts and takes over new messages. If the file is too long to read in full, brandy shows the beginning of the history with a note above it.

Each chat row shows its title, with the current status or last update on the right. Companion chats show the companion’s avatar before the title, even when closed. A session without a name shows its first message; a new chat shows New chat until you send one. The title is the same whether the chat is open or closed. If an extension clears the name, the title goes back to the first message.

### Generated titles

After the first reply in a new chat, brandy asks the chat's model for a short title, once. The title is in the language of your conversation and replaces the first message everywhere the chat appears.

- The request sends your first message and the reply text again, up to 1,500 characters each. Images, tool output, and companion prompts are not sent.
- Your provider bills the request as usual. Its tokens do not appear in the session's usage.
- A rename always wins. A chat you named, even while the first reply is running, is never titled.
- Forks and clones keep the source's name, or show their first message. Resumed chats are not titled.
- If the request fails or times out, the chat keeps its first message as the title. No error is shown and the request is not repeated.
- Turn it off in **Settings → Sessions**. The switch applies to chats started after the change; a chat that is already open keeps the value it started with.

## Search sessions

Use the sidebar search field to filter projects and chats in the tree. It matches project names, project paths, and chat titles.

Open the command palette with `⌘K` on macOS or `Ctrl+K` on Windows and Linux, then type at least two characters.

The palette searches:

- Session titles.
- User and assistant messages in recent sessions of the current project. A very long session (over 2 MB) matches by title only.
- brandy commands and settings.

Results appear as rows. Click a result to open the session.

Search reads session files. It does not change them.

## Rename a session

Open the session actions menu at the top right, then select Rename session….

Enter a new name. pi saves the name. The sidebar and top bar update.

## Fork a session

Fork starts a new session from a user message.

1. Move the mouse over a user message.
2. Click Fork from here.
3. pi creates a new session and switches to it.

The original session stays on disk. You can open it again from the sidebar.

A fork keeps the content before the user message. Messages after the fork point do not enter the new session.

If you fork from a message you just sent and pi has not saved it yet, brandy shows "This message is not saved yet. Try again in a moment." and does not fork. If pi refuses a fork, brandy shows the error and the current session stays open.

## Clone a branch

Clone copies the current active branch.

Open the session actions menu, then select Clone branch. pi creates a new session at the current position and switches to it.

Fork and clone differ in one way:

- Fork starts from a user message.
- Clone starts from the current active leaf and keeps the full branch.

## Session tree

The session tree shows the branches of the current session.


Press `⌘⇧T` on macOS or `Ctrl+Shift+T` on Windows and Linux. You can also select Session tree… from the session actions menu.

The tree lists all nodes:

- User messages.
- Assistant messages.
- Compaction summaries.
- Branch summaries.
- Other pi entries.

The active node has a Current label.

Click a node to move the active leaf there. New messages continue from that node. The old branch stays on disk.

The bottom of the tree has two options:

- Summarize the branch I leave: ask pi to summarize the abandoned branch before the switch.
- Clone branch: copy the current branch without switching the original session.

## Export a session

Open the session actions menu, then select Export as HTML….

pi writes an HTML file next to the session file. brandy shows the export path.

The session must be open and the pi process must be available.

## Reveal the session file

Select Reveal session file. brandy opens the folder that contains the session file.

pi manages the session file. Do not change it by hand while pi runs.

## Close a session

Select Close session, or press `⌘W` (`Ctrl+W` on Windows and Linux).

Closing stops the pi process. It does not delete the session file. Open the session again to resume it.

## Delete a session

Single session:

1. Move the mouse over the chat row in the sidebar.
2. Click the trash icon.

You can also select Delete session… from the session actions menu.

Several sessions:

1. Click Select chats in the Projects header.
2. Check the sessions to delete.
3. Click Delete.
4. Confirm the deletion.

brandy closes open sessions, then moves the session files to the system Trash.
Your project files are untouched. You can restore the files from the system
Trash. brandy has no separate undo.

## Multiple sessions

brandy can open multiple sessions. Each session has its own pi process.

brandy can send a system notification when a background run finishes. The setting is in Settings.

If sessions are running, brandy asks before you quit. Quit and stop stops all sessions.

## Next

- [Composer](/guide/composer): send messages and use attachments.
- [Changes and files](/guide/changes): review pi changes.
- [Trust, approvals, and plan mode](/guide/approvals): control tool calls.
