# Data, security, and privacy

brandy uses a fresh profile at `~/.brandy-agent/`. It does not import personal settings, provider credentials, or sessions from another app installation or terminal pi.

| Path relative to the profile | Contents |
| --- | --- |
| `settings.json` | App preferences, recent projects, and project trust decisions. Settings from brandy 0.1 also keep the companions as they were before they moved to files |
| `agent/` | Personal configuration and resources for pi launched by brandy |
| `agent/agents/` | Your companions, one Markdown file each |
| `agent/companions.json` | Companion IDs, file names, and avatars |
| `sessions/` | Session history in pi's JSONL format |
| `extensions/` | The app's bundled bridge, separate from pi's personal `agent/extensions/` |

**Settings → Diagnostics** shows the profile path and app settings file. **Settings → Pi configuration → Defaults** shows which configuration files pi uses. Window state lives in the platform configuration directory under `brandy-agent`. Drafts, the list of open chats, and the last selected chat are WebView data, not part of the JSONL history. On Windows, brandy uses `~/.brandy-agent/WebView2` for this data.

## What brandy and pi write

pi writes the session history and its own `agent/auth.json`. brandy reads the history to display conversations; it does not rewrite its contents. Deleting a session in the app moves the file to the system Trash.

brandy changes pi's `settings.json`, `models.json`, or `mcp.json` only when you explicitly save in the app. Edits preserve unknown fields. If one of these personal configuration files is a symbolic link, the app writes the target and keeps the link. brandy writes companion files in `agent/agents/` and a trusted project's `.pi/agents/` only when you save or delete a companion; deleting moves the file to the system Trash. brandy does not write pi's `auth.json` or `trust.json`. Commands you always allow are kept in brandy's own `approvals.json` (mode 0600), not in pi's files or session files. If you save a custom provider with an API key, the key is stored in `models.json`. The app can tell the UI if a key is configured without returning its value.

Sign-in terminal output and credentials are not part of diagnostics. A reported pi error can contain recent stderr; brandy does not redact messages written by pi. Review diagnostics and error messages before sharing them.

## What goes to your model provider

pi sends your conversation to the provider of the session's model. With **Generate session titles** on, brandy sends one more request after the first reply in a new chat: the first message and the reply text, up to 1,500 characters each. That usage is billed by your provider and is not shown in the session's usage. See [Generated titles](/guide/sessions#generated-titles).

With **Compact the context at** set to a share, pi compacts earlier than it would by itself: it sends the older messages to the session's model to summarize them, as it does for any compaction. When you change the setting, click **Apply again**, sign in, or save or remove a provider in brandy, brandy writes it to pi's `settings.json` as a `reserveTokens` value per model under `compaction.modelOverrides`. It changes only the values it wrote, which it records in its own `settings.json` (`compactOverrides`), and removes them when you choose **Only when nearly full**. See [Compact earlier](/guide/models#compact-earlier).

In Auto permission mode, each tool call that the built-in checks flag, and that is not one of the calls that always ask, sends one more request to the session's model: the tool name, the command or the extension tool's input (up to 2 KB), the reasons it was flagged, the workspace path, the operating system, and your latest message (up to 1 KB). File contents are not sent. The usage is billed by your provider and is not shown in the session's usage. brandy saves the model's reason for each automatic approval in the session file as an entry that is not sent back to the model. See [Auto](/guide/approvals#auto).

When you click **Fetch models** for a custom provider, brandy sends one request from your computer to the provider's model-list address, with the key from the form or the key stored for that host. It sends no conversation content and keeps nothing from the answer except the IDs, names, and declared context window, maximum output, and reasoning of the models you add. See [Fetch a provider's models](/guide/models#fetch-models).

## What goes to your speech service

brandy sends a request from your computer to the speech service you chose in two cases:

- **Preview voice** in Settings → Voice sends a sample sentence. No conversation content is sent.
- **Read aloud** on a reply sends that reply's text, without code blocks, images, or link addresses, in parts of about 500 characters, or shorter parts on a service that reads a reply as one voice session. Nothing is sent until you click the button, and nothing else from the session is sent. With **Auto read** on in the composer, what pi writes in answer to each message you send afterwards is sent the same way without a click, while it is written, including the remarks before tool steps.

Each request also carries the model, the voice, and the speed. A provider's key goes only to that provider's address; for another address, brandy reads the key from the environment variable you named and does not store it. The audio of the reply read last stays in memory so it can be replayed, and is dropped when you read another reply, open another session, or close the window. It is never written to disk. The service may bill each request, and that usage is not shown in a session's usage. See [Voice](/guide/settings#voice).

## Settings file

If the app settings file is malformed, brandy saves its bytes next to it as `settings.json.corrupt-<time>`. At startup it uses defaults; during an open session it keeps the current settings in memory. If the file cannot be read, brandy does not overwrite it. See [Settings](/guide/settings) for reset and restore steps.

Back up `~/.brandy-agent/` if you need its settings and conversation history. The `agent/` directory may contain credentials; keep the backup private and do not commit it to a project. Closing brandy before restoring a backup avoids overwriting live state. Back up window state separately if you need it.

## Git and untrusted repositories

Project trust controls whether pi loads project-specific resources and whether brandy runs Git in the repository. brandy reads pi's trust decisions but stores its own approvals separately. A trusted ancestor in pi can grant trust to projects below it. The bundled file preview and search can show ignored files before trust because they do not run Git.

brandy disables Git hooks, `core.fsmonitor`, and external diff and text-conversion programs for the Git commands it starts. Filters such as Git LFS can still run. With Git 2.44 or later, status, diff, and revert do not fetch missing blobs from a partial clone. Worktree creation can still fetch what it needs; older Git can fetch on other operations as well. Commits made in brandy run no hooks and are not signed; when your Git configuration signs commits (`commit.gpgSign`), brandy refuses to commit. Git run by pi or by a session tool is not subject to these rules.

pi can still find ancestor `AGENTS.md` files and shared personal skills such as `~/.agents/skills`. This is pi's resource discovery, not import from another profile. Trust prompts, approvals, and plan mode are product controls, not a sandbox. Extensions and tools run with the current user's permissions. Use an isolated environment when you need stronger limits.

## Remote images and links

HTTP and HTTPS images in session Markdown load directly. An image can disclose your IP address or make a request to a service on your device. brandy blocks `data:` and `file:` images. Links open only after you click them. Use network isolation if those requests must not occur.
