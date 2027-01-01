# Settings

brandy stores application settings in `~/.brandy-agent/settings.json`. Changes apply immediately and remain after a restart.

Open Settings:

1. Click Settings at the bottom of the sidebar.
2. Or press `⌘,` (`Ctrl+,` on Windows and Linux).


The dialog has a section list on the left. Click a section to show only that
section. The search field filters sections by their titles and settings. If the
current section does not match, the first matching section opens at once, so
you do not need to switch sections or scroll through the whole dialog.

## Appearance

The theme mode has three choices:

- System: follow the operating system.
- Light.
- Dark.

### Palette

Four palettes are available:

- Amber (default): warm neutral surfaces with an amber accent.
- Graphite: cool neutral surfaces with a steel blue accent.
- Teal: cool neutral surfaces with a deep teal accent.
- Ink: neutral gray surfaces with a near-black accent.

A palette applies to both light and dark mode. It changes surfaces, the brand accent, and focus rings; layout and text sizes stay the same. In every palette, primary actions are near-black in light mode and near-white in dark mode.


Existing settings keep Amber after an upgrade. If an older settings file has no palette, brandy also uses Amber. The palette is saved in `settings.json` as `palette` with the values `amber`, `graphite`, `teal`, or `ink`.

The interface supports English and Chinese. Language offers **System**, **English**, and **中文**; the System option shows which language it currently gives. On first launch, brandy follows your operating system's preferred languages: the first one brandy supports decides, so Chinese (Simplified or Traditional) shows the Chinese interface and anything else shows English. brandy has Simplified Chinese only, so a Traditional Chinese system shows Simplified Chinese. Your region and time zone are not used. If you upgraded from an earlier version, brandy keeps the language you had; pick System to follow the operating system instead. A change to the operating system's language applies the next time brandy starts. After a language change in Settings, the interface text updates, and so does the menu bar. On macOS, the menu items macOS adds itself (dictation, emoji, Services) switch the next time brandy starts.

Chinese interface example:


Show raw extension widgets controls extension widgets.

- The default is off.
- When it is on, an expandable widget area appears above the composer.
- Widgets use a terminal layout and can take a lot of space.

## Notifications

Notifications controls system notifications when a background run finishes.

- The Test notification button checks permission.
- The switch has no effect when the system does not allow notifications.
- brandy sends a completion notification only when brandy is not in the foreground.

## Sessions

**Generate session titles** is on by default. After the first reply in a new chat, the chat's model writes a short title. The first message and reply, up to 1,500 characters each, go to your provider once more, and that usage is not shown in the session's usage. Turn it off to keep the first message as the title. The switch applies to chats started after the change. See [Generated titles](/guide/sessions#generated-titles).

**Compact the context at** chooses when pi compacts the context. **Only when nearly full**, the default, leaves it to pi, which compacts when fewer than 16,384 tokens are free. With 50% to 90%, pi compacts once the context uses that share of the model's context window, also in the middle of a long task; brandy writes the choice to pi's settings for each model, again after you sign in or save or remove a provider, and shows how many models it applied to; **Apply again** writes it once more, for example after a pi update added models. A model whose context window is too small for the share keeps pi's own limit. Each compaction is one more request to your provider. The choice applies to chats opened after the change. See [Compact earlier](/guide/models#compact-earlier).

## Voice

Voice sets the speech service brandy uses to read replies aloud, and lets you hear it first.

- **Speech service**: a custom provider from Models and providers that has a base URL, or **Another address** for a service that is not a model provider, such as one running on your computer.
  - A provider uses its own base URL and key. The key is sent only to that provider's address.
  - Another address takes a **Base URL** that includes `/v1` and, if the service needs a key, a **Key variable**: the name of an environment variable that holds the key, such as `TTS_API_KEY`. brandy does not store the key. Set the variable before starting brandy. Without a key variable the address must be on this computer (`localhost` or `127.0.0.1`).
- **Speech model** and **Voice ID**: type them as the service names them. **Load voices** asks the service for its voices and lists them by name, with the ID in parentheses; choosing one fills in its ID. Many services have no such list, and you then type the voice ID.
- **Speed**: 0.25 to 4; 1 is the normal speed.
- **Preview voice** sends one short sentence with the settings shown, saved or not, and plays the answer. Click again to stop. The service may charge for it.
- **Read replies aloud** adds a Read aloud button to each finished reply. See [Read a reply aloud](/guide/interface#read-a-reply-aloud).
- **Save voice settings** stores the section as a whole, the checkbox included.

The service must offer the OpenAI speech endpoint, `POST <base URL>/audio/speech`. See [Data, security, and privacy](/reference/data#what-goes-to-your-speech-service) for what is sent.

## Text and input

Code font size affects:

- Markdown code blocks.
- The diff dialog.
- Tool output.
- File previews.
- The sign-in terminal.

The default is 13 px. The selectable range is 10 px to 22 px.

Interface size scales the whole window, including dialogs. The default is 100%. At a large size the window holds less, so the sidebar and the right panel open over the transcript, as in a narrow window.

Send on Enter controls the send key.

- On: Enter sends, and Shift+Enter adds a new line.
- Off: Enter adds a new line, and `⌘Enter` (`Ctrl+Enter` on Windows and Linux) sends.

The composer shows the current key hint at the bottom right.

## Pi configuration

Open Settings, then select a Pi configuration section in the left list. The
sections are Defaults, Models and providers, Skills, Extensions, and MCP
servers. They read pi's configuration in the brandy profile and show:

- Default provider, model, and thinking level.
- Custom providers and models from `models.json`.
- Skills that pi discovers and the paths configured in `settings.json`.
- Extension files, configured paths, and package sources.
- MCP servers from `mcp.json`.

Settings → Pi configuration → Defaults shows the pi agent directory for brandy (by default `~/.brandy-agent/agent/`) and the full paths of its `settings.json`, `models.json`, and `mcp.json`. It also shows the project `.pi` configuration file paths when a project is open. Reveal pi config folder selects the agent directory in the file manager.

The default provider and model fields are searchable. Open the dropdown and
type; the current label is selected, so typing replaces it and filters the
list. The model list shows only the
selected provider. When the provider is Automatic, the model popup has a
provider list on the left; select a provider there to filter the models.

Sign in in Models and providers selects a provider from the list that pi
reports. brandy runs pi's sign-in in the same profile. brandy does not keep a separate copy of the credentials or log them.
See [Models and sign-in](/guide/models).

The Skills section puts Add skill path above the list and filters the list as
you type. The skills.sh link opens the public skills directory. The Extensions
section puts the path and package forms above their lists. The MCP servers
section links to pi's MCP documentation.

Changes write pi's files directly. brandy writes pi's `settings.json` and
`models.json` only when you save, and it preserves fields it does not edit.
The Open MCP servers button in the MCP servers section opens the MCP dialog; see
[MCP servers](/guide/mcp). If a trusted project sets its own startup model,
the Defaults section shows a note; the project value wins for new sessions in that project.

When pi's configuration changed since your last confirmation, a separate Pi
configuration dialog opens at launch. Review the list and click Use this
configuration.

brandy does not write pi's `auth.json`, `trust.json`, or session files.

## pi executable

brandy needs the pi executable.

Automatic search order:

1. The path in Settings.
2. `PATH`.
3. Common install locations:
   - `$BUN_INSTALL/bin/pi`, default `~/.bun/bin/pi`
   - Homebrew directories
   - npm, pnpm, and Volta global directories
4. The login shell `PATH`.

When you start brandy from Finder or a desktop launcher, brandy reads the login shell `PATH`. This lets a pi script installed by bun or npm find node.

Actions:

- Enter an absolute path, then click Use path. The path becomes the only source.
- Click Check to run detection again.
- Clear the input, then click Use path to return to automatic detection.

The status line shows the version and path. The version must be `pi >= 1.6 < 2`.

When the path does not run, brandy shows the error for that path and does not switch to another installation.

## Approvals

Default for new sessions sets the permission mode new sessions start with: Default, Auto, or Full access. Auto lets an AI check with the session's model approve low-risk calls; each check is a small extra request billed by your provider. Choosing Full access asks for confirmation. Existing sessions keep their own mode; change it with the shield button next to Plan in the composer.

Use brandy approvals controls built-in approvals:

- When it is on, brandy forces built-in approvals on.
- When it is off, brandy turns built-in approvals off. This is useful when you use another guard.
- When another guard is present, built-in approvals are off by default.

The checkbox applies only to sessions started after the change, including a closed session you reopen. Open sessions keep the setting they started with. A fork or clone of an open session runs in that session's process and keeps its setting. The permission mode applies only in sessions started with approvals on; to turn approvals on for an open session, close and reopen it.

Always allowed commands lists the package commands you saved with **Always allow in this project** in an approval, by project. Remove one, or Remove all. The change applies from the next call, also in open chats. See [Always allow](/guide/approvals#always-allow).

See [Trust, approvals, and plan mode](/guide/approvals).

## Updates

Check for updates… checks for a new version now.

brandy checks once a day in the background by default.

Updates come from public GitHub Releases. An Ed25519 key signs the update archives.

The macOS build uses an ad-hoc signature. Gatekeeper can ask again after an update.

## Diagnostics

Diagnostics shows:

- App version.
- Platform and architecture.
- brandy profile directory.
- brandy application settings file path.
- pi path and version.
- Settings load error, if any.
- Backup of a damaged settings file, if any.

Diagnostics does not contain prompts, credentials, or session content.

Buttons:

- Copy report: copy the diagnostic text to the clipboard.
- Reveal data folder: find the brandy profile directory in the file manager.

Check the report for private paths before you send it.

The separate **Runtime diagnostics** section has **Generate preview** and **Copy runtime diagnostics**. Generate a snapshot of the latest 128 RPC classifications, then review it before copying. The preview and copied text contain only fixed classification codes, in recorded order, without paths, raw errors, credentials, or conversation data. An empty preview means no classifications were recorded. Generate again to refresh; leaving Diagnostics or closing Settings discards the preview. Records stay in memory for the app's lifetime; brandy does not save or upload them.

## Data directory

`~/.brandy-agent/` holds the application settings (`settings.json`), pi's personal configuration for brandy (`agent/`), and new sessions (`sessions/`). Terminal pi configuration and session history stay in place and are not imported. Drafts remain in WebView local storage, outside this directory.

If `~/.brandy-agent/settings.json` is missing, brandy starts with defaults. It does not look for settings in another installation. See [Data, security, and privacy](/reference/data) for the profile layout and backup scope.

## Reset settings

You do not need to reset after a damaged settings file: brandy keeps it as `settings.json.corrupt-<time>` and continues. See [Data, security, and privacy](/reference/data#settings-file).

1. In Settings → Diagnostics, note the application settings path (by default `~/.brandy-agent/settings.json`).
2. Quit brandy and move only that file to a backup location. Do not move the whole profile: `agent/` and `sessions/` contain sign-in state, pi configuration, and sessions.
3. Restart brandy. It opens with defaults.

## Next

- [Keyboard shortcuts](/guide/shortcuts): see all shortcuts.
- [Data, security, and privacy](/reference/data): learn where data is stored.
- [Troubleshooting](/reference/troubleshooting): solve settings and update problems.
