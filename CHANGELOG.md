# Changelog

English | [简体中文](CHANGELOG.zh.md)

The entries describe release contents, not whether installers have been published.

## Unreleased

- Always allow in this project (#303): an approval for a package command that changes only the project (npm, pnpm, yarn, or bun install, add, or remove, without global options) can be saved for a trusted project, so the exact same command no longer asks there, also in new chats. Every other command still asks each time, including commands that reach outside the project, global and machine-wide installs, and calls brandy always asks about (elevated, destructive, credential, force push, …). Settings → Approvals lists the saved commands with Remove and Remove all, which apply from the next call in open chats too. A damaged saved-approvals file applies nothing and can be reset.
- New application icon and wordmark featuring a terminal prompt and a branching execution path.
- A companion can leave parts of pi's system prompt out of its chats: pi's coding assistant introduction, tool descriptions, usage guidelines, and documentation paths, and your `APPEND_SYSTEM.md`, `AGENTS.md` files, and skill list, each on its own.
- Connect a provider from the model picker before a session starts, with guidance on when session model controls become available.
- Custom models can declare image input. Fetching a provider's models pre-fills
  it from the modalities the provider declares, and the composer warns when an
  image is attached to a model that declares text input only.
- Compact hover and keyboard-accessible controls and a single content border for Markdown code blocks, Mermaid diagrams, and tables.
- Fix an empty fullscreen Mermaid chart on macOS WebKit.
- Keep an exited chat's status visible if a delayed ready notification arrives for the same session.
- Scale the gaps between controls, such as the top bar buttons and the settings labels, with the interface size in the macOS app.
- Fix thinking staying on after choosing Off for a custom OpenAI-compatible model: brandy now finds how the provider turns thinking off, saves it in `models.json`, and stops offering Off for a model that can't turn it off.
- Settings → Voice: choose an OpenAI-compatible speech service (an existing provider, or another address with its key in an environment variable), a model, a voice, and a speed, and preview the voice.
- Read a reply aloud: with "Read replies aloud" on in Settings → Voice, each finished reply has a Read aloud button. Stopping and reading the same reply again reuses the audio already fetched. On a speech service with voice sessions (MOSS-TTS-Realtime served by codec.cpp), a long reply is read in one session, so the voice no longer resets its intonation between parts. An Auto read switch in the composer reads what pi writes in answer to each message you send while it is on, a sentence at a time as it is written.
- Speech from a streaming service is buffered before it plays, so it no longer stutters; the voice list shows each voice by its name.
- Smoother streaming replies: text from a provider that sends large chunks is revealed at an even pace instead of jumping, a long reply no longer stalls and then jumps, the transcript glides to new lines while you follow it, and the window around the transcript no longer redraws for every update. With reduced motion turned on, text appears as it arrives.
- Update mygo to 0.11.1. On Windows, Ctrl+wheel no longer zooms the page; use View → Zoom In and Zoom Out, or the interface size in Settings. A crash of the packaged app is written to `crash.log` in the logs folder.
- Compact with focus… (Session menu, command palette, session actions, and the context usage panel) asks what the compaction summary must keep and passes it to pi. Compact context still compacts in one step; the menu item is now "Compact Context" without an ellipsis.
- Fix a chat that looked stuck after a context overflow (#302): a successful compaction now clears the old error and shows the context size as unknown until the next reply, and Compact context refreshes the context size. The error banner offers Compact context and Dismiss instead of closing the chat, and explains pi's compaction outcomes (overflow recovery failed, nothing to compact, already compacted, aborted, timed out). The row above the composer says why pi is compacting. A failed reply that pi removed from the context folds into a "Failed reply, removed from context" line, and other messages pi removed or edited are marked. A custom model without a context window notes that pi assumes 128,000 tokens.
- Delete a message or a reply from the model context (#300): Delete in a message footer, after a confirmation, stops sending the message to the model, with the replies and tool results that belong to it. The deleted messages fold into an "N messages deleted" line, with Undo until you send the next message. The messages stay in the session file, so deleting frees no disk space.
- Compact earlier (#303): Settings → Sessions → Compact the context at chooses a share of the model's context window, from 50% to 90%. After a reply that brings the context to that share, pi summarizes older messages, without interrupting a run; pi still compacts by itself when the context is nearly full. The row above the composer says when a compaction was started by the threshold, and a message sent during a compaction between replies, or while the session tree moves to another point, now waits, read only, and goes when it ends, instead of failing; Esc keeps it in the composer unsent, and files cannot be attached while it waits.
- Starting brandy again while it runs brings the open window to the front instead of starting a second copy, so two copies can no longer write the same session.
- Review a plan before approving it (#303): Edit plan… on the Plan ready card opens the plan to edit, with notes for the implementation and a choice of the model that carries it out. pi's plan reply stays as written; the edited plan and the notes go with the approval as a new message and show under "Plan approved. Starting.". A model pi cannot switch to approves nothing. Approve and start on the card still approves in one click.
- Reloading the window (View → Reload, or Reload window after an error) stops every session's pi process; before, sessions other than the reopened chat kept running out of sight, using tokens and holding approval requests. Saved chats stay on disk and can be reopened.
- Slim the context without a model call (#303): Slim context… (Session menu, command palette, session actions, and the context usage panel) shows how many old tool outputs, images, and thinking blocks it would take out and about how many tokens that frees, and keeps the most recent turns intact (2 by default). Long tool outputs and images become short notes for the model and old thinking is left out where the provider allows it; the transcript and the session file keep everything, a "Context slimmed" line records it, and the slim lasts across restarts and is respected by compaction.
- Move between replies (#139): `⌘[` and `⌘]` (`Ctrl+[` and `Ctrl+]` on Windows and Linux), Session → Previous Reply and Next Reply, or the command palette move the view to the start of the previous or next reply. Moving up stops following a running reply; Next past the last reply returns to the latest message. Typing in the composer is not interrupted, and a screen reader announces which reply is shown.
- Fix Find in chat… in the command palette, which closed the palette without opening the find bar.
- Stage and commit from the Changes panel (#303): a checkbox on each file stages or unstages it, and the diff dialog stages, unstages, or discards chosen hunks (discarding asks first). The commit box below the list commits what is staged with your Git identity. brandy refuses a hunk action when the file changed after it was shown. Commits made in brandy run no Git hooks and are not signed; with `commit.gpgSign` set, brandy refuses to commit.

## 0.1.0

- Desktop interface for installed pi, with project sessions, approvals, plan mode, and Git worktrees.
- Dedicated `~/.brandy-agent/` profile. Other app or terminal pi data is not imported.
- English and Simplified Chinese guides for the app's first release.
