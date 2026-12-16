# 开发 brandy-agent

[English](README.md) | 简体中文

本目录说明如何实现和维护 brandy 桌面应用。使用方法见[用户指南](../docs-user/zh/index.md)。

## 从哪里读起

| 任务 | 文档 |
| --- | --- |
| 配置源码工作区或构建桌面应用 | [本地开发](development.zh.md) |
| 修改 Go、WebView 或 pi 集成 | [架构与数据流](architecture.zh.md)和[功能实现](features.zh.md) |
| 修改前端 | [界面与交互](ux.zh.md)和[设计系统](design-system.zh.md) |
| 验证改动 | [测试](testing.zh.md) |
| 处理打包、更新或文档站 | [构建与发布](release.zh.md)和[文档站](docs-site.zh.md) |

[决策记录](decisions.zh.md)说明跨模块契约，[常见陷阱](pitfalls.zh.md)记录防止缺陷复发的检查。修改前请阅读相关章节。

## 仓库布局

- `main.go`：启动桌面窗口、WebView 和 IPC 绑定。
- `menu.go`：原生菜单栏及其中英文标签；其中的页面命令来自 `frontend/src/app/commands.ts` 中的命令表。
- `internal/`：Go 服务。`internal/agent` 管理 pi 子进程，`internal/profile` 管理私有档案路径，`internal/bridge` 包含内嵌扩展及其测试。
- `frontend/`：React 界面、聊天状态、带类型的 IPC 客户端和 WebView 构建。`frontend/src/app/` 是按职责拆分的窗口外壳（[应用外壳](architecture.zh.md#应用外壳)）。
- `docs-user/`：简体中文和英文用户指南，由 Rspress 构建。
- `scripts/`：本地检查、打包、更新密钥和发布验证。

用户文档保持双语。新增主题时同时更新两种语言的页面和导航。工程文档说明当前行为、限制和验证方式；版本记录放在双语变更日志。[AGENTS.md](../AGENTS.md)列出检查命令和生成文件。
