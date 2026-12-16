# Develop brandy-agent

English | [简体中文](README.zh.md)

This directory describes the implementation and maintenance of the brandy desktop app. For usage, start with the [user guide](../docs-user/en/index.md).

## Start here

| Task | Reference |
| --- | --- |
| Set up the source checkout or build the desktop app | [Local development](development.md) |
| Change the Go, WebView, or pi integration | [Architecture and data flow](architecture.md) and [Feature implementation](features.md) |
| Change the frontend | [UX](ux.md) and [Design system](design-system.md) |
| Validate a change | [Testing](testing.md) |
| Work on packaging, updates, or the documentation site | [Build and release](release.md) and [Documentation site](docs-site.md) |

[Decisions](decisions.md) explains cross-cutting contracts. [Pitfalls](pitfalls.md) records checks that prevent recurring defects. Read the sections related to your change before editing.

## Repository layout

- `main.go`: desktop bootstrap, WebView, and IPC bindings.
- `menu.go`: native menu bar and its English and Chinese labels; its page commands are the table in `frontend/src/app/commands.ts`.
- `internal/`: Go services. `internal/agent` owns pi subprocesses, `internal/profile` owns private paths, and `internal/bridge` contains the bundled extension and its tests.
- `frontend/`: React UI, local chat state, typed IPC client, and WebView build. `frontend/src/app/` is the window shell, split by responsibility ([App shell](architecture.md#app-shell)).
- `docs-user/`: English and Simplified Chinese user guide, built by Rspress.
- `scripts/`: local checks, packaging, update keys, and release verification.

Keep user-facing docs bilingual. Add a topic to both language trees and update their navigation together. Engineering documents describe active behavior, limits, and tests; release history belongs in the bilingual changelogs. [AGENTS.md](../AGENTS.md) lists the repository checks and generated files.
