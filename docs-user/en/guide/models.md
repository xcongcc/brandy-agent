# Models and sign-in

brandy runs pi with personal model configuration and sign-in state in `~/.brandy-agent/agent/`. Terminal pi configuration and sign-in state are not imported. Sign in separately in brandy when using an account or API key. Existing environment-variable configuration still works as before.

## Review pi's configuration

brandy reads pi's configuration at launch. When the configuration changed since
you last confirmed it, the Pi configuration dialog opens. It lists:

- The default provider, model, and thinking level from `settings.json`.
- Custom providers and models from `models.json`.
- Skills, extensions, and packages.
- MCP servers from `mcp.json`.

Click Use this configuration to record the review. Settings → Pi configuration → Defaults shows the actual agent directory and configuration file paths.

brandy writes pi's files only when you save in the dialog. It never writes
pi's `auth.json`, `trust.json`, or session files.

## Sign in to a provider

There are two entry points:

1. Settings → Pi configuration → Models and providers → Sign in.
2. The Connect a provider prompt in the chat area.

On Windows, in-app sign-in needs Windows 10 version 1809 or later. On older versions, use [Sign in from a terminal](#sign-in-from-a-terminal) instead.


Steps:

1. Choose a provider from the list. The list comes from pi and is searchable.
2. Select a sign-in method.
3. Click Start sign-in.
4. Finish the sign-in in the terminal inside the app.

Sign-in methods:

| Method | Behavior |
|---|---|
| Account sign-in | Opens the provider's browser sign-in flow |
| API key | Asks for the key in the terminal |

The actual command is:

```sh
pi auth login <provider>
```

brandy runs this command in the same profile it uses for chats. pi saves its sign-in state in `~/.brandy-agent/agent/auth.json`.

Notes:

- brandy does not log the terminal output.
- The diagnostics report does not contain credentials.
- Only one sign-in terminal can be open at a time.
- Closing the sign-in window stops the sign-in process.
- On Windows, cancelling sign-in also ends the command-line processes that sign-in started, including hidden ones. Windows that sign-in opened, such as the browser, stay open. A sign-in that finishes normally ends nothing.
- If you are not sure of the provider ID, read the [pi provider documentation](https://pi.dev/docs/latest/providers).

After in-app sign-in, brandy refreshes the model list for the active session if it has started. If it has not started, the session will load its models when it starts.

## Sign in from a terminal {#sign-in-from-a-terminal}

Use this method when in-app sign-in is not available, for example on Windows versions before Windows 10 version 1809. brandy shows the terminal commands instead of offering in-app sign-in.

Sign in from a terminal and point pi at brandy's profile. `PI_CODING_AGENT_DIR` selects the pi configuration directory; brandy uses `~/.brandy-agent/agent`. Without it, the sign-in goes to terminal pi's own profile, and brandy does not see it.

Command Prompt:

```bat
set PI_CODING_AGENT_DIR=%USERPROFILE%\.brandy-agent\agent
pi auth login <provider>
```

PowerShell:

```powershell
$env:PI_CODING_AGENT_DIR="$env:USERPROFILE\.brandy-agent\agent"
pi auth login <provider>
```

Add `--api-key` to enter an API key instead of the account sign-in:

```sh
pi auth login <provider> --api-key
```

The variable applies only to that terminal window. After sign-in, return to brandy. If the session has started, click the refresh button in the model picker. Otherwise, start or open a session to load its models.

A provider key in an environment variable still works without sign-in. Set the variable for your user account, then restart brandy.

## Configure defaults and custom providers

Open Settings → Pi configuration → Defaults.

Defaults:

- Default provider and model: the startup choice for pi and new sessions.
- Thinking level: the startup level. Automatic uses pi's own choice.
- Empty values remove the setting, so pi chooses automatically.
- The provider and model fields are searchable. The model list shows only the
  selected provider. When the provider is Automatic, the model popup shows a
  provider list on the left; select a provider there to filter the models.

Models and providers:

- The dialog lists the providers in pi's `models.json`.
- Add provider creates a provider with a base URL, API type, key, and models.
- Each model has an ID, optional name, context window, maximum output, a
  reasoning flag, and an image input flag. Models are listed in the order of
  `models.json`.
- Fill in the context window with the model's real limit. Without one, pi
  assumes 128,000 tokens, and the row says so. If the real limit is smaller,
  automatic compaction starts too late and replies fail with a context
  overflow.
- A successful explicit selection in the model picker switches the current session and saves the personal default model for new sessions.

### Thinking levels of a custom model {#thinking-levels}

When Reasoning is checked, a model row has **Thinking levels**. Its summary
lists the levels pi will offer for the model in the thinking menu. Open it to
change pi's `thinkingLevelMap`:

- **off** to **high**: **pi default** keeps pi's own value for the level,
  **Hidden** removes the level from the menu, and **Custom value** sends the
  value you type (for example `reasoning_high`) to the provider. For **off**,
  Hidden reads **Can't turn off**: thinking can't be turned off for this
  model, and on the OpenAI Responses APIs pi then doesn't send the "none"
  effort.
- **xhigh** and **max** are offered only when turned **On** with a value.
- A value can't be empty or longer than 100 bytes. A value that is already in
  `models.json` is kept as it is, even if brandy would not accept it.
- When every level is hidden, a warning says pi has no level to offer.
- When Reasoning is off, pi ignores the levels; brandy keeps them in
  `models.json`.

Sampling parameters (`samplingParams`, `samplingParamsByThinkingLevel`) are
shown read-only. They apply only to OpenAI-compatible APIs; edit
`models.json` to change them.

brandy writes only what you change. Saving without a change leaves
`models.json` as it is, and renaming a model keeps its other fields, such as
`cost` and `compat`; comments written about the old ID are removed. If
`models.json` changed after you opened the provider, Save is refused: cancel,
then edit the provider again.

### Image input of a custom model {#image-input}

pi sends an image only to a model whose `input` includes `image`; for any
other model it replaces the image with `(image omitted: model does not support
images)`. A custom model that can see images therefore needs both the model
itself and that declaration:

- Check **Image input** on the model row. brandy writes
  `"input": ["text", "image"]`; clear it to keep the model text-only.
- When you fetch a provider's models, brandy pre-fills the flag from the
  provider's own declaration (`modalities.input`,
  `architecture.input_modalities`, or `supports_vision`). It never guesses from
  the model name. A provider that declares nothing leaves the flag clear, so
  turn it on yourself when you know the model supports images.
- If the model comes from pi's built-in catalog rather than `models.json`,
  brandy cannot edit it. Add a provider entry for that model, or edit pi's
  configuration directly.

Saving or removing a provider refreshes open sessions automatically. If you edit
`models.json` directly on disk, click **Refresh models** in **Model & thinking** to
reload it into the open session without restarting. The composer warns when you
attach an image to a model that declares text input only. It does not block the
message; pi still omits the image.

### Fetch a provider's models {#fetch-models}

Instead of typing each model ID, you can ask the provider which models it has:

1. In Add provider or Edit, fill in the API type, base URL, and key.
2. Click **Fetch models** next to Models. While it runs, **Cancel fetch**
   stops it.
3. Search the list and check the models you want, or click **Add all (N)** to
   add every listed model that is not in the form yet. Each check adds a model
   row to the form; unchecking removes that row. Model IDs you typed yourself
   stay, and rows already in the form are not changed. A provider can have at
   most 500 models; when Add all reaches that limit, or the form is already
   full, a note says how many it added and how many it skipped.
4. Check context, maximum output, and reasoning on the new rows, then click
   **Save provider**. Nothing is saved before that, and the default model does
   not change.

Changing the API type, base URL, or key settings cancels any pending fetch
and discards its list and notices, even if you restore the previous inputs.
Model rows already added to the form stay. Click **Fetch models** to get a
new list.

A new row is filled with what the provider declares about the model: its
context window, its maximum output, reasoning when the provider says the model
supports it, and image input when the provider declares image modalities.
Fields the provider does not declare stay empty and show
**Not declared**; pi then uses its default. A line under the list says how
many added models have such fields. When the provider declares a value
brandy cannot use, such as a negative number, text, or a maximum output larger
than the context window, the field stays empty and the row shows **Needs
manual check** with the reason. Fill it in yourself.

Fetching works for these API types:

| API type | Request |
| --- | --- |
| `openai-completions`, `openai-responses` | `<base URL>/models` with the key as `Authorization: Bearer` |
| `anthropic-messages` | `<base URL>/v1/models` with the key as `x-api-key`. Anthropic base URLs end without `/v1`, as pi expects. |

Other API types cannot list models; add them by hand.

Which key is sent:

- A key you type is sent without leading or trailing spaces. `$NAME` or `${NAME}` uses the environment
  variable that brandy, and so pi, sees. A variable that is not set, or is
  empty, stops the fetch with its name.
- A key that starts with `!` (a command) is not run for fetching. Type the
  key itself to fetch, or add the models by hand.
- When you edit a provider and leave the key blank, brandy uses the stored key
  only if the base URL still points to the same host, port, and scheme. For
  another host, type the key again.
- The `headers` and `authHeader` stored for the provider are sent whenever the
  base URL points to that same host, port, and scheme, whether the key is
  stored or typed, and never to another host.
- Without a key (a new provider, or **Remove stored key**), the request has
  no key. Local servers such as LM Studio often need none.

brandy makes the request itself, from your computer, only when you click
Fetch models. It uses the same proxy settings as pi: the `HTTPS_PROXY`,
`HTTP_PROXY`, and `NO_PROXY` environment variables, or pi's `httpProxy` setting
when they are not set; brandy does not use the system proxy. Certificates in
`NODE_EXTRA_CA_CERTS` are trusted as pi trusts them. The key never appears in
the app, logs, or diagnostics.

The list shows the first 200 matches; type to narrow it. brandy reads at most
5,000 models. Changing the base URL, key, or API type clears the list; fetch
again for the new values. Unchecking a model also removes the context and
output limits you set on its row.

If the fetch fails, a note says why, and you can still add models by hand. See
[Fetching models fails](/reference/troubleshooting#fetching-models-fails).

Available model names come from `pi --list-models`. Built-in providers use pi
sign-in; `models.json` adds compatible endpoints and model overrides.

When you save a custom provider key, the key is written to pi's `models.json`.
brandy never reads it back, and the field stays blank on the next edit. `$NAME`
uses an environment variable when pi starts. Advanced fields such as `compat`,
`headers`, `cost`, and `modelOverrides` stay editable in `models.json`.

pi accepts `//` comments and trailing commas in `models.json`. brandy edits
the file in place, so comments, trailing commas, key order, and indentation
stay as you wrote them. Only the values you changed are rewritten:

- A new provider is added after the last one, and a new model after the
  provider's last model.
- Removing a provider or a model also removes its comments: the comment block
  directly above it and a comment on the same line after it. A comment
  directly above a provider, with no blank line in between, counts as that
  provider's. To keep a section comment, put a blank line after it.
- Renaming a model removes the old model and adds a new one, so the old
  model's comments go with it.
- An empty `models.json` counts as an empty file.

If brandy cannot read the file the way pi does (for example, a `/* */` block
comment or a syntax error), it does not change the file and shows the error.
Fix the file by hand, then save again.

## Model picker

Click the model name below the composer or choose Model & thinking from the Session menu. Before a session starts, the picker offers the existing provider connection flow but cannot list or select session models. Open an existing session or start a new one to use the session controls.

The model picker shows:

- The current model.
- The available models.
- The provider and context window for each model.
- The thinking levels for the current model.
- The automatic context compaction switch.

The model list comes from pi configuration and sign-in state. Once the session has started, click the refresh button to read it again. The refresh button is disabled before the session starts.

After pi confirms your selection, brandy saves the provider and model ID as the default in its personal pi profile, without changing the default thinking level. This default applies across projects and app restarts; trusted projects can override it. Other open sessions are not switched. If saving fails, brandy reports the error separately and keeps the model selected in the current session.

## Thinking level

Some models support thinking levels.

pi provides the available levels. They usually include `off`, `low`, `medium`, and `high`. Different models can have different ranges.

After a change, the next messages use the new thinking level.

OpenAI-compatible providers turn thinking off in different ways. The first time you choose `off` for a custom OpenAI-compatible model, brandy sends a few short requests to find the setting the provider obeys and saves it in the model's `models.json` entry. This takes a few seconds and happens once per model.

- If the model keeps thinking whatever brandy asks, brandy says so and `off` is no longer offered for it.
- If the check fails, for example because of the key or the network, brandy shows the reason and keeps the current level.
- To check again, remove `thinkingLevelMap.off` and `compat.thinkingFormat` from the model in `models.json`.

## Automatic context compaction

pi can compact the context automatically near the limit.

- The switch is on by default.
- When you turn it off, a run can fail at the context limit.
- You can also select Session → Compact Context from the menu to compact manually.

### Compact earlier {#compact-earlier}

By default pi compacts when fewer than 16,384 tokens of the context window are free: at about 87% of a 128,000-token window, and at over 98% of a 1,000,000-token window. To compact earlier, open Settings → Sessions and choose a share in **Compact the context at**, from 50% to 90%.

- When the context uses that share of the model's context window, pi summarizes the older messages. pi checks between the steps of a run too, so a long task with many tool calls is compacted along the way and goes on without being stopped.
- brandy writes the choice to pi's settings for every model pi lists at that moment, and again after you sign in or save or remove a provider in brandy. Settings shows how many models it applied to. A model that appears another way, for example after you update pi, uses pi's own limit until you click **Apply again** next to that number.
- If you set `reserveTokens` for a model yourself in pi's `compaction.modelOverrides`, brandy keeps your value and says so.
- A model with a small context window is not affected. pi keeps the most recent part of the conversation after a compaction, about 20,000 tokens unless your pi settings say otherwise; if the share you chose is less than twice that, pi would compact again after a turn or two, so the model keeps pi's own limit and is not counted. With pi's defaults this means a window under 80,000 tokens at 50%. The same holds when the share is not earlier than pi's own limit, such as 90% of a 128,000-token window.
- Each compaction is one more request to your provider.
- If you send a message while pi compacts on its own, pi queues it. If you send one while a compaction you started runs, the composer turns read only and shows "Sends after the compaction · Esc cancels"; press Esc or click the cancel button in place of Send to keep the message in the composer.
- Turning off the automatic compaction switch in the model picker turns off this threshold too.
- The setting applies to chats opened after the change.

After compaction, the transcript shows a summary. brandy keeps the history on screen. pi continues with the summary.

### Compact with focus {#compact-with-focus}

To tell pi what the summary must keep, choose **Compact with focus…** from the Session menu, the command palette, the session actions menu, or the context usage panel. Write the focus, for example "the failing tests, the API decisions, and the next steps", and click **Compact** or press `⌘Enter` (`Ctrl+Enter` on Windows and Linux). Enter starts a new line.

- pi adds the focus to the instructions it uses to write the summary. pi's summary already lists the goal, constraints, progress, decisions, and next steps, so the focus is for what must not be lost.
- The focus can be up to 4,000 characters. Above that, the dialog shows the count and Compact is unavailable.
- The dialog closes when the compaction starts; the row above the composer shows the progress.
- Compact context everywhere else compacts at once, without a focus.

### Slim the context {#slim-context}

Long tool outputs, images, and the model's thinking from earlier turns take up much of the context after a while. Slimming takes them out without a model call, so nothing is summarized and nothing is sent to your provider.

Choose **Slim context…** from the Session menu, the command palette, the session actions menu, or the context usage panel. The dialog shows what would be taken out: how many tool outputs, images, and thinking blocks, and about how many tokens that frees. Choose how many recent turns to keep intact (a turn is one of your messages with all the replies to it; the last 2 by default) and click **Slim**.

- A tool output of 1,000 characters or more is replaced by a short note that says how long it was and that the tool can be run again. Shorter outputs stay.
- An image, in your messages or in a tool output, is replaced by a short note.
- The model's thinking is left out of older replies from models that accept it: Claude (from Anthropic, through Bedrock, or through a gateway), Gemini, and Mistral. With other models through the Anthropic or Bedrock API, and with an OpenAI-compatible chat completions provider, only replies that did not call a tool lose their thinking, because some of these models require it next to the tool call. Replies through OpenAI's Responses API, the Radius gateway, or any other API keep their thinking. The replies' text and tool calls always stay, and the dialog counts only the thinking that is taken out.
- Your own text and the model's answers are not changed.

The model sees the notes from your next message on. The transcript still shows everything, and a "Context slimmed" line records what was taken out. The session file keeps the original messages, so slimming frees no disk space. After your next message, slimmed messages carry an "Edited in context" mark.

- Slim context is available only while pi is not running.
- Slimming cannot be undone. Like deleting messages, it belongs to the branch you slimmed: going back in the session tree to a message before the "Context slimmed" line, or forking from one, sends the full messages again.
- The context usage percentage updates after the next reply.
- A compaction summarizes the slimmed messages, so the summary does not repeat old tool outputs either.

While pi compacts, a row above the composer says why:

- You asked for it.
- The context reached the compaction threshold: pi's own limit, or the share you set in Settings → Sessions.
- The last request did not fit in the context window. pi compacts and then tries the request once more.

pi can remove a failed reply from the context, for example before it tries again. The reply stays in the transcript as a folded "Failed reply, removed from context" line; open it to see the error. Other messages pi removed or edited carry a "Removed from context" or "Edited in context" mark. Messages you deleted fold into an "N messages deleted" line; see [Delete messages](./sessions.md#delete-messages).

If compaction fails, or the request still does not fit after pi tried again, a banner above the transcript says what to do next. Compact context compacts again, and Dismiss hides the banner and keeps the chat open. See [The context is full](../reference/troubleshooting.md#the-context-is-full).

## Context usage

The bottom right of the composer shows the context usage percentage. Click it to see the used and total token counts, an estimated split by system prompt, tools, skills, project context, and messages, the free space, and buttons to compact or slim the context.

The percentage comes from pi session statistics. It includes the system prompt, tool definitions, history, and the current answer. After moving to another point in the session tree, the display refreshes the usage and estimates the split for the selected branch.

After a compaction the size is not known until the next reply, so the button shows **?**.

When usage is high, you can:

- Compact the context manually, with or without a focus.
- [Slim the context](#slim-context) to take out old tool outputs, images, and thinking without a model call.
- Create a new session.
- Switch to a model with a larger context window.

## No models available

If sign-in or model configuration is missing, the chat area shows "No models are available".

Steps:

1. Click Connect or open Settings.
2. Complete provider sign-in.
3. If the session has started, return to it and click the refresh button in the model picker. Otherwise, start or open a session to load its models.

If models are still missing, check pi model configuration and sign-in state. See the [pi documentation](https://pi.dev/docs/latest/models).

## Credential safety

- pi saves its sign-in state in `~/.brandy-agent/agent/auth.json`.
- brandy does not read that sign-in file.
- A custom provider key that you save goes to `~/.brandy-agent/agent/models.json`. brandy does not
  show it again and does not store it in its own settings.
- Fetch models sends the key only to the provider's model-list address, and
  a stored key only to the host it was saved for.
- brandy does not write credentials to logs, diagnostics, or session files.
- Do not save API keys in project files.
- Do not post screenshots or logs with secrets to a public issue.

## Next

- [MCP servers](/guide/mcp): connect external tools.
- [Settings](/guide/settings): change settings other than models.
- [Troubleshooting](/reference/troubleshooting): solve sign-in and model problems.
