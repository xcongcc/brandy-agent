# Changelog

English | [简体中文](CHANGELOG.zh.md)

The entries describe release contents, not whether installers have been published.

## Unreleased

- Companions are Markdown agent files in pi's format (`~/.brandy-agent/agent/agents/`), editable outside brandy, with an optional description. A trusted project can add its own in `.brandy-agent/agents/`. Companions from `settings.json` move to files on first start; chats keep their companion.

## 0.1.0

- Desktop interface for installed pi, with project sessions, approvals, plan mode, and Git worktrees.
- Dedicated `~/.brandy-agent/` profile. Other app or terminal pi data is not imported.
- English and Simplified Chinese guides for the app's first release.
