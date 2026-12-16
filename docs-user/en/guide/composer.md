# Composer

The composer sends messages and selects files, models, and work modes.


## Send a message

With the default settings:

- Press Enter to send.
- Press Shift+Enter for a new line.

If you turn off Send on Enter:

- Press Enter for a new line.
- Press `⌘Enter` (`Ctrl+Enter` on Windows and Linux) to send.

The setting is in Settings > Text and input. The composer shows the current key hint at the bottom right.

When an input method uses Enter to confirm text, that Enter only confirms the text. It does not send or queue the message or select a brandy suggestion.

brandy shows “Sending…” while pi confirms submission. Pressing Send again during this step does not send a duplicate.

While pi runs, Enter adds the message to the current run. The hint shows "Enter queues · Esc stops".

While pi compacts the context between replies, pi accepts no message. A message you send then waits: the composer turns read only and the hint shows "Sends after the compaction · Esc cancels". It goes when the compaction ends. Press Esc or click the cancel button in place of Send to keep the message in the composer unsent. A message you send while the session tree moves to another point waits the same way ("Sends after moving in the session tree · Esc cancels"). While a message waits you cannot attach files; press Esc first, then attach and send again.

## Queued messages

A message sent while pi runs waits in pi's queue. The queue shows above the composer:

- **Queued**: pi reads it at its next step in the current run.
- **After this run**: pi runs it when the current run ends.

A queued message leaves the list when pi sends it to the model; it then appears in the chat. Hover over or Tab to a long message to read all of it.

**Edit queued messages** moves every queued message back to the composer, before the text you are typing. pi cannot take back a single queued message. Only text comes back: images attached to a queued message, and messages that an extension queued, are dropped.

## Automatic retries

When the model provider returns a temporary error, such as an overloaded server, pi tries again after a short wait. The row above the composer shows the attempt ("Retrying 1 of 3"), the seconds until the next try, and the error. During the countdown, **Stop retrying** cancels the retry; the run then ends without an error message. Once the next try has started, it can no longer be cancelled this way; use Stop instead.

## Stop a run

A running session shows a square stop button.

- Click the stop button to stop the current run.
- Press Esc to stop. When an inline dialog is open, Esc does not stop the run.

Stop first moves the queued messages back to the composer, so pi does not run them after the stop. The same rules as Edit queued messages apply: only text returns. Stop also cancels a pending retry.

Stop affects only the current session. Other sessions keep running.

## Drafts

Each session keeps its own draft.

- Switching sessions keeps the draft.
- Closing brandy keeps the draft in local storage.
- If pi rejects a submission, its draft and attachments stay in the composer.
- Deleting a session also deletes its saved draft.

Drafts stay on this computer. They do not enter the pi session file.

## Insert a project file

Type `@` to search project files.

1. Type `@` in the composer.
2. Type part of a file name or path.
3. Select a file in the suggestion list.

On Windows, search accepts either `/` or `\` as path separators. On macOS and Linux, `\` matches a literal backslash in a file name.

Controls:

- `↑` and `↓` move the selection.
- Enter or Tab inserts the file.
- Esc closes the suggestion list.

The composer inserts `@path`. pi reads the file with its own file tools.

The file list comes from Git. Without Git, brandy walks the project directory. It skips common build and dependency directories.

## Use pi commands

Type `/` at the start of the composer to list pi commands.

Commands come from:

- Commands registered by pi extensions.
- Prompt templates.
- Skills.

Select a command to insert `/command`. pi runs it after you send the message.

brandy also has commands that start with `brandy-agent-`, for example `/brandy-agent-plan`. The interface usually calls these commands. You do not need to type them.

## Add attachments

The composer accepts images and text files.

- Click the paperclip button, then select a file.
- Paste an image.
- Drag a file into the composer.

Limits:

| Type | Limit |
|---|---|
| Image | 10 MB per file |
| Text | 512 KB per file |
| Binary | Not supported |

Images are sent as image attachments for the message. Text is appended to the message inside a `<file>` tag. The selected model must declare image input; otherwise pi replaces each image with a placeholder, and the composer warns when you attach one. See [Image input of a custom model](/guide/models#image-input).

Attachments appear above the composer. Click the delete button on an attachment to remove it. In a new chat, attachments go with the first message, which can be attachments only.

## Select a model and thinking level

The composer shows the current model.

- Click the model name to open the model picker.
- After you select a model, brandy asks pi to switch the model for the current session.
- The model sets the available thinking levels. pi provides the levels.
- The model picker also turns automatic context compaction on or off.

The model list comes from pi configuration and sign-in state. If no model is available, the composer shows a sign-in prompt.

## Context usage

The bottom right of the composer shows the context usage percentage. Click it to see the used and total token counts, an estimated split by system prompt, tools, skills, project context, and messages, the free space, and a Compact context button.

- The percentage comes from pi session statistics and is refreshed after moving to another point in the session tree. The estimated split uses the selected branch.
- pi can compact the context automatically near the limit, or after a reply at a share you choose in Settings → Sessions; see [Compact earlier](/guide/models#compact-earlier).
- You can turn off automatic compaction in the model picker, or compact manually from the menu or the context usage panel, with or without a [focus](./models.md#compact-with-focus).

After compaction, the transcript shows a summary. Old messages stay on disk. pi uses the summary for the older context.

## Plan toggle

The Plan button below the composer switches plan mode.

In plan mode:

- pi uses read-only tools.
- brandy blocks file changes and common mutating commands.
- The model writes a plan first.

Click the button again to turn plan mode off.

When a plan is ready, a card above the composer lets you approve it and start, edit it before approving, keep planning, or exit plan mode. See [Approve a plan](/guide/approvals#approve-a-plan).

If the project already has another plan command, the button inserts that command instead of controlling the built-in plan mode.

Plan mode is not a sandbox. See [Trust, approvals, and plan mode](/guide/approvals).

## Permission mode

The shield button after Plan shows the session's permission mode. In Default and Auto it is a bare shield (half filled in Auto); point at it to see the mode name. In Full access it also reads Full access, except in a narrow window. Click it to switch between Default, Auto, and Full access. Full access asks for confirmation first.

See [Choose a mode](/guide/approvals#choose-a-mode).

## Send button

The round button on the right sends the message.

The send button is disabled when:

- pi is not available or the version is not compatible.
- The session is loading.
- The composer is empty and has no attachments.

When pi is not available, the composer shows "Connect a provider to start". Sign in first.

## Next

- [Changes and files](/guide/changes): review changes from tools.
- [Models and sign-in](/guide/models): manage models and providers.
- [Keyboard shortcuts](/guide/shortcuts): see all shortcuts.
