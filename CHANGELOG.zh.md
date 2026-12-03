# 变更日志

[English](CHANGELOG.md) | 简体中文

下列条目记录版本内容，不代表安装包已发布。

## 未发布

- 伙伴改为 pi 格式的 Markdown agent 文件（`~/.brandy-agent/agent/agents/`），可在 brandy 之外编辑，并可填写简介。受信项目可以在 `.brandy-agent/agents/` 中添加自己的伙伴。首次启动时，`settings.json` 中的伙伴会迁移为文件，对话仍关联原伙伴。

## 0.1.0

- 用桌面窗口操作已安装的 pi，支持项目会话、审批、计划模式和 Git worktree。
- 使用独立的 `~/.brandy-agent/` 档案，不导入其他应用或终端 pi 的数据。
- 为首版提供英文和简体中文指南。
