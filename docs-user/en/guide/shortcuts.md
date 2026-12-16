# Keyboard shortcuts

brandy uses native menus and shows `⌘` on macOS and `Ctrl` on Windows and Linux.

On macOS the shortcuts use `⌘` only. `Ctrl` shortcuts such as `Ctrl+B`, `Ctrl+F`, and `Ctrl+K` keep their macOS text-editing meaning in text fields (for example, move back a character), so they do not toggle the sidebar or open find or the command palette. A shortcut fires only with exactly the keys listed: with an extra key such as `Alt` or `AltGr` held, it does not.

## Global

| Action | macOS | Windows / Linux |
|---|---|---|
| Command palette | `⌘K` | `Ctrl+K` |
| New session | `⌘N` | `Ctrl+N` |
| Open project | `⌘O` | `Ctrl+O` |
| Close session | `⌘W` | `Ctrl+W` |
| Settings | `⌘,` | `Ctrl+,` |
| Show or hide the sidebar | `⌘B` | `Ctrl+B` |
| Show or hide the changes panel | `⌘⇧G` | `Ctrl+Shift+G` |
| Session tree | `⌘⇧T` | `Ctrl+Shift+T` |
| Compact context | `⌘⇧C` | `Ctrl+Shift+C` |
| Model and thinking | `⌘⇧M` | `Ctrl+Shift+M` |
| Find in chat | `⌘F` | `Ctrl+F` |
| Previous reply | `⌘[` | `Ctrl+[` |
| Next reply | `⌘]` | `Ctrl+]` |
| Stop the current run | `Esc` | `Esc` |

`Esc` stops a run only when:

- The current session is running.
- No inline dialog is open.
- Focus is not in the find bar.
- Esc is not used by an input method to cancel composition.

Before it stops the run, `Esc` moves the queued messages back to the composer, so pi does not run them afterwards.

## Composer

| Action | Key |
|---|---|
| Send | Enter |
| New line | Shift+Enter |
| Change the send key | Send on Enter in Settings |
| Send when Send on Enter is off | `⌘Enter` / `Ctrl+Enter` |
| Insert a file reference | `@` |
| Open pi commands | `/` |
| Move through suggestions | `↑` / `↓` |
| Insert a suggestion | Enter or Tab |
| Close suggestions | Esc |

While pi runs, Enter adds the message to the current run. The composer hint shows "Enter queues"; the queue appears above the composer (see [Queued messages](./composer.md#queued-messages)).

## Conversation

Tab reaches the message list before the messages in it.

| Action | Key |
|---|---|
| Scroll the messages | `↑` / `↓`, Page Up / Page Down |
| First or latest messages | Home / End |
| Show or hide a tool call's output | Enter or Space on its title |
| Previous or next reply | `⌘[` / `⌘]`, `Ctrl+[` / `Ctrl+]` |

The reply keys work wherever focus is, including the composer, where they leave focus and the text alone. From the message list they move focus to the reply. Next past the last reply returns to the latest message. On keyboards where `[` and `]` are not separate keys, the keys can differ: on a German layout use `Ctrl+Ü` for the previous reply, and on Windows also `Ctrl+ß` and `Ctrl+´`; the Session menu and the command palette always work. See [Move between replies](./interface.md#move-between-replies).

## Find in chat

| Action | Key |
|---|---|
| Next result | Enter |
| Previous result | Shift+Enter |
| Select the search text again | `⌘F` / `Ctrl+F` |
| Close and return focus | Esc |

An Enter that confirms an input method candidate does not move to a result. See [Find in chat](./interface.md#find-in-chat).

## Compact with focus

| Action | Key |
|---|---|
| Compact | `⌘Enter` / `Ctrl+Enter` |
| New line | Enter |
| Cancel | Esc |

Compact with focus has no shortcut of its own; open it from the Session menu or the command palette. See [Compact with focus](./models.md#compact-with-focus).

## Commit message

| Action | Key |
|---|---|
| Commit | `⌘Enter` / `Ctrl+Enter` |
| New line | Enter |

In the diff dialog, Tab moves between hunk checkboxes and Space selects one. See [Stage changes](./changes.md#stage-changes).

## Sidebar

The projects and chats in the sidebar are one stop for Tab. Tab enters at the item you last used, or at the open chat.

| Action | Key |
|---|---|
| Next or previous item | `↓` / `↑` |
| First or last item | Home / End |
| Expand a project, or go to its first chat | `→` |
| Collapse a project, or go from a chat to its project | `←` |
| Open the chat, or select the project | Enter or Space |
| Delete the chat (asks first) | Delete or Backspace |
| From the search field into the list | `↓` |

After Select chats, Space or Enter checks or unchecks a chat.

## Changes panel

| Action | Key |
|---|---|
| Move between the Changes, Files, Plan, and Agents tabs | `←` / `→` |
| First or last tab | Home / End |
| Show the focused tab | Enter or Space |

## Command palette

| Action | Key |
|---|---|
| Next item | `↓` |
| Previous item | `↑` |
| Run | Enter |
| Close | Esc |

The arrows follow the rows in the order they are shown, group by group. One Esc closes the palette, even with text in the field. An Enter that confirms an input method candidate does not run a row.

## Inline dialogs

| Action | Key |
|---|---|
| Send text | `⌘Enter` / `Ctrl+Enter` |
| Back to the composer, request stays open | Esc |
| Cancel | Click the close button at the top right |

When a request appears and you are not typing elsewhere, focus moves to the request, not to an option, so Enter or Space alone does not answer it; press Tab to reach the options. If you are typing in the composer, focus stays there. Esc in the dock moves focus to the composer and leaves the request waiting; it does not cancel the request or stop the run. Unlike pi in the terminal, where Esc cancels, brandy waits for you to choose. After you answer, focus moves to the next request or back to the composer.

## Menus

Menu actions match the shortcuts. Some actions have no shortcut:

- Rename session.
- Export HTML.
- Reveal session file.
- Check for updates.
- Open pi documentation.
- Open mygo documentation.

Menu text follows the interface language. On macOS, menu items macOS adds itself switch the next time brandy starts.

## Related pages

- [Composer](/guide/composer)
- [Sessions](/guide/sessions)
- [Settings](/guide/settings)
