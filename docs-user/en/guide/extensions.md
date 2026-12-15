# Extensions

brandy uses the pi extension system. pi loads extensions, and brandy displays their interface and results.

## Extension locations

Extension locations for pi in brandy:

```text
~/.brandy-agent/agent/extensions/   personal extensions for brandy
<project>/.pi/extensions/   project level
```

You can also install extensions with pi package management. See the pi documentation for the install method.

A project extension triggers project trust before it loads. Load only code you have checked. Before trust, the Pi configuration dialog lists project-configured paths but does not read them.

Extensions have the same system permissions as pi. Read the source or the release notes before you install one.

## Review and add extensions

Open Settings → Pi configuration → Extensions. The section lists:

- Extension files in pi's user folder. After you trust a project, its
  extension files are listed too. pi discovers `.ts` and `.js` files and
  package directories with `index.ts`, `index.js`, or a `package.json`
  `pi.extensions` entry.
- Paths configured in `settings.json`.
- Package sources from `settings.json`.

pi's built-in extensions (`builtin:...`) are not listed as files.

You can:

- Add an extension file or folder path. brandy writes the `extensions` list in
  pi's user `settings.json`.
- Add a package source. brandy writes the `packages` list. pi installs the
  package at the next session start.
- Remove a path or package source that you configured. If the path is an
  extension that pi already discovers, the discovered row shows the remove
  button, and the extension stays discovered after removal. If you configured a
  folder whose extensions pi already discovers, the folder has its own row, and
  removing it leaves those extensions loaded.
- Show an item in the file manager.

brandy does not delete extension files. It cannot disable an auto-discovered
extension from this dialog; delete or move that file instead. To manage resources within packages in the brandy profile with `pi config` in a terminal, set `PI_CODING_AGENT_DIR` to the full path to `~/.brandy-agent/agent/` for that command.

## Load extensions

pi loads extensions when a session starts.

After you change an extension, close the session and open it again. The specific load behavior depends on the extension documentation.

brandy does not install extensions and does not keep a second extension list.

## Extensions with specific support

brandy has specific display code for these extension APIs. Other extensions use
the generic tool card and RPC dialog path.

| Extension | What brandy shows | Limit |
|---|---|---|
| `pi-subagents` | Agents tab and subagent cards, from `subagent` tool calls and results | The optional host component protocol is not implemented |
| `@juicesharp/rpiv-ask-user-question` | Inline question card with options and selected answers | Uses the tool's RPC fallback |
| `@juicesharp/rpiv-todo` | Plan tab reads `rpiv-todo-state` custom entries | Read-only view |
| `cc-safety-net`, `@juicesharp/rpiv-permissions` | Detected as an existing guard; brandy approvals stay off by default | Their rules run inside pi and are not shown in brandy |
| `pi-lens`, `pi-web-access`, `pi-open-artifact`, and other tools | Generic tool cards; statuses, widgets, and dialogs from RPC | No custom `ctx.ui.custom()` components |

The bundled `brandy-agent-bridge` adds only `brandy-agent-*` commands: session tree, plan mode,
and approvals. It does not take a common command name.

This table lists the integrations that brandy handles by name. It is not a
compatibility guarantee for every extension version. Read the release notes
when an extension changes its RPC interface.

## Extension interface

brandy supports the interface that pi RPC provides:

| pi capability | brandy display |
|---|---|
| Tool calls and results | Tool cards |
| `select` | Inline select dialog |
| `confirm` | Inline confirm dialog |
| `input` | Inline input box |
| `editor` | Inline multiline editor |
| `notify` | Toast notification |
| `setStatus` | Status rail above the composer |
| `setWidget` | Expandable widget area when the setting is on |
| `set_editor_text` | Write to the composer |

Extension dialogs appear above the composer. They do not cover the transcript.


## Unsupported interface

The pi RPC mode does not support some terminal interface features:

- `ctx.ui.custom()` custom components.
- Custom editors and terminal input.
- Terminal theme switching.
- Terminal header, footer, and working message.
- `setTitle`: brandy stores the extension title, but the current interface does not display it.
- Some TUI-only features.

brandy does not fake these features. An extension must detect the runtime and provide a text or RPC fallback.

If an extension provides only `custom()`, it may have no interface in brandy. Read the extension documentation.

## Built-in bridge

brandy includes a small bridge extension that fills RPC gaps.

File location:

```text
~/.brandy-agent/extensions/brandy-agent-bridge-<version>.ts
```

It registers only `brandy-agent-*` names:

- `/brandy-agent-navigate`: session tree navigation.
- `/brandy-agent-plan`: plan mode.
- `/brandy-agent-delete`: deleting messages from the model context.
- `/brandy-agent-refresh-models`: live model registry reload.
- `brandy-agent:plan` and `brandy-agent:guard`: status keys.

It registers only `brandy-agent-*` names and does not take common names from other extensions. It will not hide an extension you installed.

brandy removes old bridge files during an upgrade. Do not load an unknown bridge by hand.

## Extension conflicts

- When another guard extension is present, brandy turns off built-in approvals by default.
- When another plan command is installed, the interface uses that command.
- Extension errors appear in the session and are not dropped.

## Tool cards

Built-in tools have dedicated cards:

- shell
- read
- edit
- write
- grep
- find
- ls
- todo
- ask_user_question
- subagent

Other extension tools use a generic card. The generic card shows the tool name, arguments, result, and error state.

## Status and widgets

An extension can set status text.

- The status appears above the composer.
- brandy shows up to 6 status entries.
- Long statuses are shortened. Hover over a status, or move to it with Tab, to see its extension and the full text.
- ANSI color codes are removed.
- Widgets are off by default. You can turn them on in Settings.

Widgets use a terminal layout. They can take a lot of space.

## Extension errors

When an extension throws an error, the session shows the source and the message.

Steps:

1. Check whether the extension supports pi RPC mode.
2. Check the extension version.
3. Close the session and open it again.
4. To reproduce the problem in terminal pi with the same extensions, set `PI_CODING_AGENT_DIR` to the full path to `~/.brandy-agent/agent/` for that command.

## Next

- [Trust, approvals, and plan mode](/guide/approvals): control extension tool permissions.
- [Settings](/guide/settings): turn on widgets and notifications.
- [Troubleshooting](/reference/troubleshooting): solve extension load problems.
