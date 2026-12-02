# 安装与第一次运行

## 安装发布版本

从项目的 [GitHub Releases](https://github.com/xcongcc/brandy-agent/releases) 下载适合你系统的文件。发布说明列出了每个系统对应的文件，以及在终端中一行安装的命令。brandy 不捆绑 pi：请另行安装 [pi](https://pi.dev) `>= 1.6 < 2`。brandy 使用你安装的 pi，但不沿用终端 pi 的登录状态。Linux 运行时需要 WebKitGTK。Windows 使用 WebView2。

### 打开未签名的安装包 {#open-an-unsigned-installer}

这个版本没有做代码签名：既没有 Apple Developer ID 签名，也没有 Windows 代码签名证书，也没有经过 Apple 公证。macOS 应用只有 ad-hoc 签名。因此 macOS 和 Windows 无法确认下载文件的发布者，会在第一次打开时提示。提示的原因是缺少签名，而不是在文件中发现了问题。放行之前，请先[核对下载文件](#check-a-download)。

在 macOS 15 Sequoia 及更高版本上：

1. 打开磁盘映像，把 brandy 拖到「应用程序」，再从那里打开。macOS 无法验证这个应用，会阻止第一次启动。关闭提示，不要把应用移到废纸篓。
2. 打开「系统设置 → 隐私与安全性」。
3. 在「安全性」下找到关于 brandy-agent 的提示，点击「仍要打开」。
4. 在随后的对话框中再次确认「仍要打开」，按要求输入密码。

每个安装的副本只需要放行一次。安装新下载的磁盘映像后，需要再放行一次。

如果你习惯用终端，也可以移除隔离属性，效果相同。只对已经核对过的文件这样做：

```sh
xattr -dr com.apple.quarantine /Applications/brandy-agent.app
```

在 Windows 上，Microsoft Defender SmartScreen 显示「Windows 已保护你的电脑」时：

1. 点击「更多信息」。
2. 确认文件名就是你下载的安装包，然后点击「仍要运行」。

如果组织策略或智能应用控制禁止未签名程序，就不会出现「仍要运行」按钮。请联系管理员，或[从源码运行 brandy](#run-from-source)。

在 Linux 上，`.deb`、`.rpm` 和 `.tar.gz` 包不会出现这个提示，按常规方式安装即可。

用终端命令安装时情况不同：

- 在 macOS 上，`install.sh` 用 `curl` 下载应用，`curl` 不会把文件标记为从互联网下载，所以 macOS 不会提示。脚本不修改隔离属性。替换应用之前，它会核对压缩包的大小，并用项目的更新公钥验证签名。
- 在 Linux 上，`install.sh` 安装便携压缩包，不需要这些步骤。
- 在 Windows 上，`install.ps1` 下载适合这台电脑的安装包，用 `SHA256SUMS` 核对它的 SHA-256，然后运行它。如果 SmartScreen 仍然提示，按上面的步骤操作。

### 核对下载文件 {#check-a-download}

每个发布版本都附带 `SHA256SUMS`，列出所有安装包、压缩包和脚本的 SHA-256 校验值。把它下载到你的文件所在的文件夹，计算文件的校验值，再与同名文件那一行比较。

在 macOS 上：

```sh
shasum -a 256 brandy-agent-0.1.0-arm64.dmg
```

在 Linux 上，`sha256sum` 可以一次核对文件夹中所有列出的文件：

```sh
sha256sum --check --ignore-missing SHA256SUMS
```

在 Windows 上，在 PowerShell 中运行：

```powershell
Get-FileHash .\brandy-agent-setup-0.1.0-amd64.exe -Algorithm SHA256
```

`Get-FileHash` 输出大写字母，`SHA256SUMS` 使用小写字母。字母和数字相同，校验值就一致。把示例中的文件名换成你下载的文件。

`SHA256SUMS` 与发布文件一起发布，本身没有签名。校验值一致说明文件完整、与发布页上的文件相同，但不能证明发布者是谁。

## 从源码运行 {#run-from-source}

要自己构建 brandy，请安装 [Go](https://go.dev/dl/) 1.27.4 或更高版本、[Bun](https://bun.sh/) 1.4.5 和 [pi](https://pi.dev) `>= 1.6 < 2`。WebKitGTK 和 WebView2 的要求同上。

在项目目录中运行：

```sh
bun install
bun run dev
```

这会打开桌面应用。`bun run dev:web` 是使用模拟数据的浏览器预览，不会运行 pi。

## 选择 pi

在「设置」中找到「pi 可执行文件」。自动查找会检查环境变量指定的候选、`PATH` 和常见安装目录。在支持的平台上，`PATH` 包含登录 shell 提供的路径。确认设置页显示兼容的 pi 版本。

要指定某个安装，输入它的绝对路径并点击「使用此路径」。如果该文件无法运行或版本不兼容，brandy 不会改用其他安装。在修正路径或恢复自动查找之前，不能启动新会话或登录。已经打开的会话继续使用启动时的进程。

## 打开项目并决定是否信任

从侧边栏打开项目文件夹，或按 `⌘O`（macOS）或 `Ctrl+O`（Windows 和 Linux）。请选择项目根目录，而不是单个文件。

如果信任对话框列出项目内的设置、扩展或技能，先检查这些资源。信任后，pi 可以加载项目本地资源，brandy 可以在项目中运行 Git 命令。扩展可以用 pi 的操作系统权限执行代码。如果不了解这个项目，先拒绝并检查。brandy 保存自己的信任决定，不写入 pi 的信任文件。

## 检查配置并登录

打开「设置 → pi 配置」，查看 pi 将加载的默认模型、自定义提供商、技能、扩展、软件包和 MCP 服务器。如果 brandy 提示配置发生变化，请先检查再开始会话。

brandy 使用 `~/.brandy-agent/` 下的独立档案，不导入其他安装的凭据、设置或会话。如果没有可用模型，点击「连接提供商」，或打开「设置 → pi 配置 → 模型和提供商 → 登录」。应用内终端会执行 `pi auth login`。pi 将登录状态保存到新档案；brandy 不写入 `auth.json`，也不记录终端输出。如果 Windows 无法启动应用内登录，请用新档案[在终端中登录](/guide/models#sign-in-from-a-terminal)，再刷新模型列表。

## 开始对话

先试一个不用改文件就能验证的任务，例如「解释这个项目的入口」。桌面会话能正常运行时，pi 的回答会流式出现，工具调用会显示为卡片。设置页会显示正在使用的 pi 版本。浏览器预览不能验证这些行为。

接下来可以阅读[项目](/guide/projects)、[会话](/guide/sessions)和[模型与登录](/guide/models)。
