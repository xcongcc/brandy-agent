English | [简体中文](README.zh.md)

# brandy-agent

brandy is a desktop coding assistant. Keep conversations organized by project, review code changes beside the chat, and decide when the assistant can use its tools.

## What you can do

- Resume a conversation, return to an earlier message with the session tree, or start a chat with a saved companion prompt.
- Read streaming replies and tool output. Attach files or images, switch models, and keep a draft for each session.
- Review diffs and manage Git worktrees in trusted projects.
- Use plan mode to separate exploration from edits, and configure which tool calls need approval. These controls are not a sandbox.

## Get started

Download brandy from [GitHub Releases](https://github.com/xcongcc/brandy-agent/releases/latest); see [Install and first run](docs-user/en/guide/install.md) for each system, including how to open the unsigned installers. To run from source instead, install [Go](https://go.dev/dl/) 1.27.4 or later, [Bun](https://bun.sh/) 1.4.5, and [pi](https://pi.dev) `>= 1.6 < 2`. brandy uses your installed copy of pi and does not bundle it. The same guide lists the platform requirements.

```sh
bun install
bun run dev
```

Open a project folder to get started. To preview the interface with mock data, run `bun run dev:web`.

## Where your data lives

brandy uses its own profile at `~/.brandy-agent/`. It does not import settings, credentials, or conversations from other installations. Sign in separately if your provider requires it. See [Data, security, and privacy](docs-user/en/reference/data.md) for details on storage and project trust.

## Documentation and development

- [User guide](docs-user/en/index.md) · [中文使用指南](docs-user/zh/index.md)
- [Development setup](docs-dev/development.md) · [Architecture](docs-dev/architecture.md)
- Run `bun run docs:dev` to read the user guide locally. Run `bun run check` for the project checks.

The source code is [MIT-licensed](LICENSE). See [Notices](NOTICE.md) for upstream attribution, artwork, and third-party licenses.
