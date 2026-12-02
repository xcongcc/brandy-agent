[English](README.md) | 简体中文

# brandy-agent

brandy 是一款桌面编程助手。你可以按项目整理对话，边聊边查看代码改动，并决定哪些工具调用需要你的批准。

## 可以做什么

- 继续已有对话，用会话树回到较早的消息，或用保存的伙伴提示词开启新对话。
- 阅读流式回复和工具输出，附加文件或图片，切换模型，并为每个会话保留草稿。
- 在受信任的项目里查看差异，管理 Git worktree。
- 用计划模式把探索和修改分开，按需审批工具调用。这些控制不是沙箱。

## 开始使用

从 [GitHub Releases](https://github.com/xcongcc/brandy-agent/releases/latest) 下载 brandy；各系统的安装步骤，包括如何打开未签名的安装包，见[安装与第一次运行](docs-user/zh/guide/install.md)。也可以从源码运行，需要安装 [Go](https://go.dev/dl/) 1.27.4 或更高版本、[Bun](https://bun.sh/) 1.4.5 和 [pi](https://pi.dev) `>= 1.6 < 2`。brandy 使用你本机安装的 pi，不捆绑它。各平台的要求见同一篇指南。

```sh
bun install
bun run dev
```

在 brandy 中打开一个项目文件夹即可开始。只想用模拟数据预览界面时，运行 `bun run dev:web`。

## 数据存放在哪里

brandy 使用 `~/.brandy-agent/` 下的独立档案，不导入其他安装的设置、凭据或会话。提供商需要登录时，请在这份档案中单独登录。存储和项目信任的具体边界见[数据、安全与隐私](docs-user/zh/reference/data.md)。

## 文档与开发

- [中文使用指南](docs-user/zh/index.md) · [User guide](docs-user/en/index.md)
- [本地开发](docs-dev/development.zh.md) · [架构](docs-dev/architecture.zh.md)
- 运行 `bun run docs:dev` 可在本机阅读用户指南；运行 `bun run check` 可执行项目检查。

源码按 [MIT 许可证](LICENSE) 分发。上游源码归属、图稿和第三方许可见[版权与第三方声明](NOTICE.md)。
