# Changelog

English | [简体中文](CHANGELOG.zh.md)

The entries describe release contents, not whether installers have been published.

## Unreleased

- Connect a provider from the model picker before a session starts, with guidance on when session model controls become available.
- Custom models can declare image input. Fetching a provider's models pre-fills
  it from the modalities the provider declares, and the composer warns when an
  image is attached to a model that declares text input only.
- Compact hover and keyboard-accessible controls and a single content border for Markdown code blocks, Mermaid diagrams, and tables.
- Fix an empty fullscreen Mermaid chart on macOS WebKit.
- Windows project file search accepts backslash-separated relative paths.
- Truncated UTF-8 file previews omit an incomplete trailing character.
- Fix theme and palette choices reverting when a settings refresh overlaps a save.
- Fix find in chat jumping to a code block's language label instead of matching text in the code.
- Clicking a companion reopens its unused chat in the current project, keeping drafts and attachments instead of starting another pi process.
- Remember an explicitly selected session model as the personal default for new sessions.
- Refreshing models or saving/removing a provider in Pi configuration reloads `models.json` into open sessions so newly added or edited models appear and can be selected without restarting.
- Show file names before their directories in the Files panel so long paths do not hide short file names.
- Generate and preview recent runtime diagnostic classifications before copying them, without paths or raw error text.
- Keep sidebar title filtering consistent when a chat opens or closes.
- Discard obsolete model-fetch indicators, lists, and notices when provider inputs change, including when the previous inputs are restored.
- Refresh displayed context usage and keep context details on the selected session branch after tree navigation.
- Remove previous session search results immediately when the command palette's search term or workspace changes.
- Keep sidebar session lists current when project changes overlap with asynchronous refreshes.
- Disable Copy in the file preview until the file is read successfully.
- Keep an exited chat's status visible if a delayed ready notification arrives for the same session.

## 0.1.0

- Desktop interface for installed pi, with project sessions, approvals, plan mode, and Git worktrees.
- Dedicated `~/.brandy-agent/` profile. Other app or terminal pi data is not imported.
- English and Simplified Chinese guides for the app's first release.
