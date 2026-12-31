# Troubleshooting

Check pi first. Most problems come from a missing pi, an incompatible version, or a missing sign-in.

## pi not found

In a terminal, run `where.exe pi` on Windows or `which pi` on macOS/Linux. Then run `pi --version`.

Then check pi executable in brandy Settings.

A GUI app can have a different `PATH` from a terminal. The safest fix is to enter the absolute path of pi, then click Use path.

Common paths:

```text
~/.bun/bin/pi
/opt/homebrew/bin/pi
/usr/local/bin/pi
```

## Unsupported pi version

brandy supports `pi >= 1.6 < 2`.

To upgrade, use the pi install method. For example, run the original install command again, or use a package manager.

After the upgrade, click Check in Settings.

## macOS cannot open the app

This release is not code-signed or notarized; the app has only an ad-hoc signature. Allow it once in **System Settings → Privacy & Security** with **Open Anyway**. See [Open an unsigned installer](/guide/install#open-an-unsigned-installer) for the steps and a terminal alternative.

## Windows says unknown publisher

The installer is not code-signed. In the SmartScreen prompt, click **More info**, then **Run anyway**. See [Open an unsigned installer](/guide/install#open-an-unsigned-installer). Check the download against `SHA256SUMS` first ([Check a download](/guide/install#check-a-download)). When a security policy blocks unsigned programs, [run brandy from source](/guide/install#run-from-source).

## Sign-in fails

Check:

- The provider ID.
- Network access to the provider.
- Another sign-in terminal is already open.
- The terminal shows a specific error.

Only one sign-in terminal can be open at a time. Close the old window and try again.

On Windows, in-app sign-in needs Windows 10 version 1809 or later. On older versions, [sign in from a terminal](/guide/models#sign-in-from-a-terminal) with brandy's profile.

pi runs the in-app sign-in in the same brandy profile as chats. Terminal pi sign-in does not carry over. brandy does not keep a separate copy of the credentials or change the sign-in result.

If the sign-in terminal does not respond:

1. Close the sign-in window.
2. Open Settings → Pi configuration → Models and providers, then click Sign in again.
3. Start the sign-in again.

## No models available

When the chat area shows "No models are available":

1. Click Connect and complete provider sign-in.
2. Open the model picker.
3. Click the refresh button.

If models are still missing, use Settings → Pi configuration → Defaults to confirm the agent directory, then check model configuration and sign-in state in the brandy profile. See the [pi model documentation](https://pi.dev/docs/latest/models).

## Fetching models fails {#fetching-models-fails}

Fetch models in a custom provider shows why it failed. You can always add models by hand instead.

| Message | What to do |
| --- | --- |
| The provider rejected the key | Check the key, or the environment variable it names. Some gateways need a header; add it to `headers` in `models.json` and fetch again while editing that provider. |
| This provider doesn't offer a model list at this address | Check the base URL. OpenAI-compatible base URLs usually end in `/v1`. Anthropic base URLs usually end without `/v1`. Some servers (for example Ollama's own API) have no compatible list; add models by hand. |
| The environment variable is not set | Set it where brandy starts (on macOS, apps started from the Dock do not read your shell profile), or type the key. |
| The key or a header runs a command | brandy does not run `!command` values for fetching. Type the key, or add models by hand. |
| Type the API key again to fetch models from a different host | The stored key belongs to the saved base URL's host. Type the key for the new host. |
| Couldn't reach the provider | Check the base URL and your network. brandy uses `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, and pi's `httpProxy` setting, not the system proxy. |
| Fetching from a local server works, but chat fails | With a proxy set, brandy fetches from `localhost` directly, but pi sends chat through the proxy. Add `localhost,127.0.0.1` to `NO_PROXY` where brandy starts. |
| The provider's certificate isn't trusted | For a company certificate, set `NODE_EXTRA_CA_CERTS` to its PEM file where brandy starts; pi needs the same. |
| The provider redirected to another address | Use the final address as the base URL. brandy does not follow redirects to another host. |
| The provider's answer isn't a model list | The endpoint does not return the OpenAI or Anthropic list format. Add models by hand. |

## Project extensions or skills do not load

The project is usually not trusted.

1. Check the `.pi` resources in the project root.
2. Check `.agents/skills` in the project root and ancestor directories.
3. Check the trust dialog when you open the project.
4. If you selected Don't trust, close the session.
5. Open the project again and select Trust project.
6. Create a new session.

An open session keeps the trust state from its start. After a trust change, restart the session.

If the project root or an ancestor contains `.agents/skills`, brandy also lists it as a trust resource.

## No approval prompt

Check:

- The session's permission mode is not Full access. The shield button next to Plan in the composer shows it.
- Another guard extension is present.
- The operation is in the Smart check range.

Smart uses heuristics. Some commands and extension tools do not trigger an approval.

Clear Use brandy approvals to turn off built-in approvals.

## Too many approval prompts

Check:

- brandy approvals are forced on while another guard is also present.
- Commands often use paths outside the workspace.

You can:

- Switch to Smart.
- Select Allow for this session in the approval dialog.
- Turn off the duplicate guard.

## Plan mode does not block a change

Plan mode uses rules. It is not a sandbox.

Possible cases:

- A command runs through an interpreter, for example `python3 -c`.
- An extension tool is not registered as a change tool.
- The model uses a command outside the rules.

Use a read-only file system or a container when you need strict read-only behavior.

## A session does not open

Check:

- The project directory exists.
- The session file is in `~/.brandy-agent/sessions/`. Sessions in other profiles are not listed.
- The pi executable passes its check in Settings, and the brandy model picker shows an available model.

If the session file is damaged, try another session from the sidebar, or restore the file from a backup.

## A chat does not start: brandy's bridge

brandy loads its bridge into pi for approvals, plan mode, and companions. A chat does not start without it, and the chat shows one of these messages:

- **brandy's bridge is not available.** brandy could not write the bridge file. Free disk space or fix the permissions of the `extensions` folder the message names (in `~/.brandy-agent`), then start the chat again.
- **brandy's bridge did not start in pi.** pi loaded the bridge, but it failed while starting. The message shows pi's version and the error. Update pi to a version brandy supports, or start the chat again. Settings → Diagnostics shows the pi in use.
- **pi lacks APIs brandy's bridge needs.** The pi in use does not provide what the bridge calls. Install a pi version brandy supports (see [Unsupported pi version](#unsupported-pi-version)) and click Check in Settings.

If the message stays after an update, [collect diagnostics](#collect-diagnostics) and include the message in your report.

## A tool call fails

A tool card shows the error.

Common causes:

- The command does not exist.
- Permission is missing.
- The working directory does not exist.
- The network fails.

Expand the tool card to see the full output. After you fix the cause, send the message again.

## The context is full {#the-context-is-full}

A reply fails because the conversation no longer fits in the model's context window.

When pi recognises the error, it compacts the context and tries the request once more. A row above the composer shows this. If the retry fails too, a banner says so.

Steps:

1. Click Compact context in the banner, or select Session → Compact Context from the menu. To keep specific work in the summary, use [Compact with focus](../guide/models.md#compact-with-focus). Dismiss hides the banner without closing the chat.
2. Send your message again.
3. If the banner says there is nothing to compact or the context is already compacted, one message is too large for the model. Start a new chat without the large content, such as a long paste, a large image, or a large tool output, or switch to a model with a larger context window.
4. For a custom provider, open Settings → Models and providers and check the model's context window. Without one, pi assumes 128,000 tokens; if the real limit is smaller, automatic compaction starts too late.

Some gateways rewrite the provider's error. pi then does not recognise the overflow, the banner shows the provider's error, and pi does not compact by itself. Compact context still works.

To free space without a model call, [slim the context](../guide/models.md#slim-context): old tool outputs and images become short notes, and old thinking is left out where the provider allows it. This often helps in chats that read many files or run commands with long output.

If the context often fills up during a chat, choose a share in Settings → Sessions → Compact the context at, so that pi compacts before the context is nearly full, also in the middle of a long task. See [Compact earlier](/guide/models#compact-earlier).

## Part of the window shows an error

If brandy cannot display part of the window, only that part shows an error. The rest of the window, your drafts, and running chats keep working.

- **Try again** shows the part again. A message or tool card also tries again when new output arrives.
- A Markdown answer that cannot be formatted is shown as plain text.
- If an approval request cannot be displayed, **Cancel request** answers it so pi does not keep waiting.
- If a settings dialog shows the error, a settings file may contain a value brandy cannot show. Check the file, then try again. **Copy details** includes the settings and data paths.
- If Try again fails again, or the whole window shows the error, use **Reload window**. Reloading stops every chat's pi process, including a run in progress and its pending approvals; saved chats stay in history. brandy lists the saved chats that were open again and starts pi only for the last selected one, if its restore record has not been cleared by closing it; the others start when you open them.

**Copy details** copies the diagnostics report with a list of recent interface errors: the time, the part of the window, the error type, and component names. Quoted text, file paths, and URLs in error messages are replaced by `…`. It contains no prompts, messages, or configuration values. Errors are kept only while the window is open.

## Update fails

Check:

1. The current version is older than the latest Release.
2. The Release is public.
3. The network can reach GitHub.
4. The update files for the current platform exist.
5. macOS did not block the app again with Gatekeeper.

Updates use an Ed25519 key. Do not change update files by hand.

## Settings are damaged

If brandy says the settings file **was damaged**, it has already kept the file as `settings.json.corrupt-<time>` next to `~/.brandy-agent/settings.json` and continued. To get the old settings back, quit brandy, repair the backup, and rename it to `settings.json`.

If brandy says the settings file **could not be read**, it has not changed the file. Fix the file's permissions or ownership (for example, a file created with `sudo`). The next change you save reloads it; you do not need to restart.

To start over, follow [Reset settings](/guide/settings#reset-settings). Move only the app settings file, not the whole `~/.brandy-agent/` directory, so sign-in and sessions remain available.

## Old bridge files

brandy bridge files are in:

```text
~/.brandy-agent/extensions/brandy-agent-bridge-<version>.ts
```

A normal upgrade removes old files.

If you see several bridge files:

1. Quit brandy.
2. Start it again.
3. Check that the old files are gone.

Do not load an unknown extension by hand.

## Collect diagnostics

The diagnostics report in Settings contains:

- App version.
- Platform and architecture.
- brandy profile directory and application settings path.
- pi executable path and version.
- pi status (`checking`, `not found`, `incompatible`, or `compatible`), without the raw pi error message.
- Settings load error.
- Damaged settings backup path.
- Recent interface errors, if any (see [Part of the window shows an error](#part-of-the-window-shows-an-error)).

Check the report for private paths before you send it.

When you open an issue, include:

- The diagnostics report.
- Reproduction steps.
- The error message.
- Operating system and pi version.

Do not include credentials, API keys, or a full private session.

## Next

- [Data, security, and privacy](/reference/data)
- [Settings](/guide/settings)
