# 本地开发

[English](development.md) | 简体中文

## 环境

- Go 1.27.5 或更新版本。
- C 编译器（macOS 上是 Xcode Command Line Tools，Linux 上是 gcc 或 clang）。门禁运行 `go test -race`，它需要 cgo；没有编译器时门禁失败。
- Bun 1.4.5（`package.json` 的 `packageManager`）。
- 一个可用的 pi，用于真实会话测试。
- macOS 是主要开发和运行时验证平台。

进入源码目录，按锁文件安装依赖：

```sh
bun install --frozen-lockfile
```

`bun install` 会安装 Vite+ 的提交 hook。hook 在提交时运行 `./scripts/check.sh`。

Vite+ 是项目依赖。不得全局安装 `vp`。

## 启动应用

```sh
bun run dev
```

`mygo dev` 启动应用窗口和 Vite 热更新。

只调试 Web UI：

```sh
bun run dev:web
```

打开 `http://localhost:5173`。浏览器模式使用 mock 数据和 mock 聊天流，不连接 pi。

## 常用命令

| 命令 | 作用 |
|---|---|
| `bun run dev` | 应用窗口和热更新 |
| `bun run dev:web` | 只启动 Vite |
| `bun run format` | `go fmt` 和 Vite+ 格式化 |
| `bun run check` | 运行完整检查门禁 |
| `bun run check:web` | Vite+ 格式、lint、类型检查 |
| `bun run audit` | 扫描 Go 和 npm 依赖的已知漏洞（需要联网） |
| `bun run test` | 前端 Vitest |
| `bun run test:bridge` | bridge Bun 测试 |
| `bun run test:real-pi` | 在固定的最低版本和最新已测 pi 上运行真实 pi 契约测试（需要 Node 22.19+ 和联网；见[测试](testing.zh.md#真实-pi-测试)） |
| `bun run test:smoke` | 在 Google Chrome 里对 mock 页面做浏览器冒烟（见[测试](testing.zh.md#浏览器冒烟)） |
| `bun run build` | 构建本机应用 |
| `bun run build:web` | 只构建前端 |
| `bun run generate` | 生成 `frontend/src/mygo.ts` |
| `bun run docs:dev` | 启动用户文档站 |
| `bun run docs:build` | 构建用户文档站 |
| `bun run docs:preview` | 预览用户文档站 |

完整门禁 `scripts/check.sh` 需要 Go、bun 和 `jq`（发布脚本测试使用 `jq`）。它包含：

1. Go 格式检查。范围是 Git 跟踪的 Go 文件。
2. Go 模块整洁检查（`go mod tidy -diff`）。
3. Go build、vet、test。`go.mod` 忽略 `node_modules`，npm 包可能带有 Go 代码。
4. 发布脚本测试（`scripts/test-release-verify.sh`），然后用 Bun 测试发布辅助脚本、工作流、策略差异、Go 测试报告和审计脚本。审计脚本测试（`scripts/audit.test.ts`）使用扫描器替身，不需要联网。CI 的 `frontend` 任务也运行发布辅助脚本、工作流和 Go 测试报告的测试。
5. Bun 版本固定检查（`scripts/check-bun-version.sh` 及其测试 `scripts/test-bun-version.sh`）。
6. Vite+ 格式、lint、类型检查。
7. bridge Bun 测试。
8. 前端 Vitest。
9. 生产前端构建。
10. 用户文档构建。

浏览器冒烟（`bun run test:smoke`）不在 `scripts/check.sh` 和 pre-commit 钩子里，是门禁唯一没有包含的 CI `frontend` 步骤：它需要 Google Chrome 和一个空闲端口，还要多花半分钟左右。CI 在每个 PR 上运行它。改了界面后请自己运行；详见[测试](testing.zh.md#浏览器冒烟)。

提交前运行：

```sh
bun run format
bun run check
```

不得绕过失败的格式、lint、类型或测试检查。

提交信息遵循 [Conventional Commits](https://www.conventionalcommits.org/)，例如 `feat(frontend): add the palette picker`。

## 依赖

### 更新 PR

Dependabot（`.github/dependabot.yml`）提交更新 PR：

| 生态 | 频率 | 分组 |
|---|---|---|
| Go 模块（`gomod`） | 每周一 | 所有版本更新一个 PR，安全更新一个 PR。包含间接依赖。 |
| npm（`bun`） | 每周一 | minor 和 patch 更新一个 PR；每个 major 更新单独一个 PR。 |
| GitHub Actions | 每月 | 一个 PR。 |

发布不满七天的版本会跳过（`cooldown`）。提交标题是 `build(deps): …`、`build(deps-dev): …` 和 `ci(deps): …`。

工作流把每个 action 固定到完整的提交 SHA，版本写在注释里：`uses: actions/checkout@<40 位 SHA> # v7.0.1`。`scripts/workflows.test.ts` 拒绝标签或分支引用。GitHub Actions 的更新 PR 会同时改 SHA 和注释。手动新增或更换 action 时，用 `gh api repos/<owner>/<action>/git/ref/tags/<tag>` 取 SHA；`.object.type` 为 `tag` 时，再用 `gh api repos/<owner>/<action>/git/tags/<sha>` 取到它指向的提交。

核对改动和链接指向的上游发布说明，等待 `CI` 和 `Security` 通过。涉及 UI 库（Streamdown、KaTeX、Mermaid、Base UI、Tailwind、xterm、React）的 Bun 分组还需要做 [`AGENTS.md`](../AGENTS.md) 中的 UI 检查。Go 模块分组需要运行 `bun run check`；`golang.org/x/sys` 或 `purego` 有变化时还要启动一次桌面应用。链接进应用的 Go 模块版本变化后，`frontend`、`package-macos` 作业和发版构建会报 `unreviewed Go module`，直到更新 `scripts/release-licenses.ts` 中 `reviewedGoModules` 的对应条目。对照两个版本的许可证文件，更新条目，运行 `bun run build:web` 和 `bun scripts/release-licenses.ts <输出路径>`，把新的摘要写入 `LICENSES/desktop-notices.sha256`。Dependabot 无法完成这些步骤，因此在普通 PR 中做同样的更新，并关闭 Dependabot 的 PR。Bun 更新改变了打包进前端的包的版本时，桌面应用的第三方声明也会变化，`frontend` 和 `package-macos` 会报 `desktop notices changed`。对照该包新旧版本的许可证文本，运行 `bun run build:web` 和 `bun scripts/release-licenses.ts <输出路径>`，把新的摘要写入 `LICENSES/desktop-notices.sha256`。部分包的版本固定写在 `scripts/release-licenses.ts` 中（CSS 列表、补充声明和许可证特例）：脚本会先报 `review CSS license for`、`review supplemental notice for` 或 `missing or unapproved license for`，到不了摘要这一步，对照许可证文本后更新对应条目的版本。这同样要用普通 PR 完成：在它的分支上按下文第 2、3 步重新生成 `bun.lock`，并关闭 Dependabot 的 PR。分组中的某个更新出问题时，评论 `@dependabot ignore <dependency> <version>`，或另开普通 PR 修复。只有更新改变了用户可见行为时才写 CHANGELOG。

#### 合并 Bun 更新前重新生成锁文件

Dependabot 生成 `bun.lock` 时使用的 Bun 版本可能与 CI 不同，导致无关条目变化，例如 Linux 原生包的 `libc` 元数据被移除。Bun 更新修改了 `package.json` 时，按以下步骤处理：

1. 评论 `@dependabot rebase`，拉取更新后的分支，并确认它基于当前 `origin/main`。
2. 在更新分支保留 `package.json` 的变更，只从 `origin/main` 恢复 `bun.lock`，然后用 [固定的 Bun 版本](../package.json)（`packageManager`）运行 `bun install --lockfile-only`。
3. 把 `package.json` 和 `bun.lock` 与 `origin/main` 对照，确认目标版本和必要的传递依赖已更新，无关条目及平台元数据不变。
4. 重新生成后如有变化，把锁文件修正作为 Dependabot 分支的最后一笔提交，只推送这个文件的改动。等该提交的检查通过后再合并。

不要往 Dependabot 分支推送其他人工变更。手动提交锁文件后，Dependabot 不再自动 rebase；如果需要再次更新，评论 `@dependabot recreate` 并重新核对锁文件。重建会丢弃人工提交。

只修改 `bun.lock` 的 Bun 更新（传递依赖更新）不能这样重新生成：从 `main` 恢复 `bun.lock` 会连同更新本身一起丢掉。改为对照 `origin/main` 检查其中的 `libc` 和 `hasInstallScript` 条目。保留完整时，按其他更新一样核对依赖解析结果；有缺失时，关闭该 PR，在基于 `origin/main` 的分支上用固定版本的 Bun 运行 `bun update <包名> --lockfile-only --minimum-release-age=604800`：它在上游依赖范围内更新该传递依赖，不写入 `package.json`，并保留 Dependabot 的七天冷却期；版本后缀会被忽略，结果可能与 Dependabot 提议的版本不同。随后确认只有目标包发生变化。

### 手动更新

以下内容不由 Dependabot 维护：

- **Go 工具链**：`go.mod` 的 `go` 指令。CI 和发布构建都读取它。安全扫描报告标准库漏洞时提高它。
- **Bun**：`package.json` 的 `packageManager`。工作流通过 `bun-version-file` 读取它；`scripts/check-bun-version.sh` 检查工作流以及 README、安装指南和本页写明的 Bun 版本与它一致。`@types/bun` 是类型依赖，由 Dependabot 单独更新。
- **mygo**：Go 模块 `github.com/egoist/mygo` 与 npm 包 `mygo-cli`、`mygo-runtime` 同步发布，Dependabot 忽略这三个依赖。在同一个变更中升级它们，运行 `bun run generate`，并检查桌面窗口。然后像发布的 `build` 任务那样，在 `node_modules` 为空的检出中运行 `scripts/release.sh package`（见[发布工作流](release.zh.md#发布工作流)），确认发布构建仍不需要任何 npm 包。
- **govulncheck**：`scripts/audit.sh` 中的扫描器版本。漏洞数据库每次运行时在线获取。
- **支持的最低 pi**：`piinfo.Min` 与 `scripts/pi-contract/min/package.json` 一起修改；两者不一致时 `TestPinnedContractVersions` 失败。按下文方法重新生成 `scripts/pi-contract/min/bun.lock`。

### 已测 pi 版本

`scripts/pi-contract/latest` 固定真实 pi 测试使用的最新 pi（见[测试](testing.zh.md#真实-pi-测试)）。每个新的 pi 1.x 发布后，Dependabot 在这里开一个 PR（只更新 pi 包，忽略大版本，冷却期七天）；CI 在 PR 上运行真实 pi 测试，合并即记录新的已测版本。如果 PR 的 `bun.lock` 有误，或带入了发布不足七天的传递依赖，用固定版本的 Bun 在 PR 分支上重新生成 lockfile 并推送后再合并：

```sh
cd scripts/pi-contract/latest
rm bun.lock
bun install --minimum-release-age=604800 --ignore-scripts
```

手动增加已测版本时，修改固定版本，并用同样方法重新生成 lockfile。Bun 跳过 pi 依赖的生命周期脚本，pi 不需要它们。

`package.json` 的 `overrides.katex` 是 `$katex`，跟随直接依赖 `katex`，lockfile 中只保留一个 KaTeX 版本。`overrides.parse5` 是 `^8.1.1`：Rspress 构建文档站用到的 `unhead` 2 依赖 parse5 7，而 parse5 7 没有修复 GHSA-wp8c-jm64-5g84 的版本。Rspress 依赖的 `unhead` 不再需要 parse5 7 后删除这一项。

### 安全扫描

`bun run audit`（`scripts/audit.sh`）需要联网、Go、bun 和 `jq`，不需要 `node_modules`。它对 GOOS `linux`、`darwin`、`windows` 分别运行 govulncheck，并对全部依赖运行 `bun audit`：根 `bun.lock` 以及 `scripts/pi-contract` 中的两个（CI 为真实 pi 测试安装它们）。以下情况失败：

- 任一 GOOS 上出现未登记确认的符号级 govulncheck 发现（代码调用了有漏洞的函数）。模块级和包级发现不报告，由 Dependabot 提出更新；
- 任何未登记确认的 `bun audit` 公告；
- `scripts/audit-allow.txt` 中有无效或过期的条目。

扫描依赖网络和在线数据库，所以不在 `scripts/check.sh` 和提交 hook 中。`.github/workflows/security.yml` 在修改 `go.mod`、`go.sum`、`package.json`、`bun.lock`、`scripts/pi-contract/` 或扫描本身的 PR 上运行，在每次推送 `main` 时运行，每周一 01:23 UTC 运行，也可手动运行。PR 触发 `Security` 工作流时，须等它通过再合并。这是项目规则，不是 GitHub 的必需状态检查。新公告会在 `main` 和每周运行中出现，修复它（通常是 Dependabot 安全 PR 或 `bun audit fix`），或登记确认。定时运行失败的通知发给最后修改 cron 行的用户。网络错误会让运行失败，重新运行即可。

只有暂时无法修复的公告才登记确认。如果公告只涉及夹具，在 `scripts/audit-allow.txt` 中为每份受影响的锁文件各加一行：

```text
<GHSA-… 编号> <夹具锁文件的完整相对路径> https://github.com/<owner>/brandy-agent/issues/<n> <原因>
```

范围必须是 `scripts/pi-contract/min/bun.lock` 或 `scripts/pi-contract/latest/bun.lock`。带范围的条目只匹配指定锁文件中的同一公告编号。现有不带范围的条目按编号匹配所有来源，包括根锁文件和 Go 扫描。每条登记都必须有跟踪 issue 和原因。扫描会打印匹配的条目（在 Actions 中显示为警告）。指定锁文件不再报告该公告时，删除对应的条目；不带范围的条目则在所有来源都不再报告该公告时删除。

## 开发环境变量

以下变量用于开发和调试：

| 变量 | 作用 |
|---|---|
| `BRANDY_AGENT_PI` | 指定 pi 可执行文件。正常启动也生效 |
| `BRANDY_AGENT_OPEN` | 开发模式下启动时打开项目 |
| `BRANDY_AGENT_OPEN_SESSION` | 开发模式下打开指定会话文件 |
| `BRANDY_AGENT_DEV_PROMPT` | 开发模式下会话打开后自动发送一条 prompt |
| `BRANDY_AGENT_GUARD_OVERRIDE` | 开发模式强制新会话的审批开关：`on` 或 `off` |
| `BRANDY_AGENT_INTEGRATION` | 设为 `1` 时运行真实 pi 测试 |

除 `BRANDY_AGENT_PI` 和测试变量外，其余变量只在开发模式生效。不得把这些变量写进用户指南。

## 修改 Go 服务

Go 服务的导出方法会被绑定到页面。

新增方法时：

1. 在服务结构体上添加导出方法。
2. 运行 `bun run generate`。
3. 在 `frontend/src/lib/api.ts` 增加需要的包装。
4. 运行类型检查和测试。

注意事项：

- 每个导出方法都会成为渲染进程可调用的 IPC 方法。
- 不得为测试或内部使用导出方法。
- 参数来自页面时，按不可信输入校验。
- 路径参数要检查工作区边界和符号链接。
- 错误要带上下文，不得静默返回零值。

`frontend/src/mygo.ts` 是生成文件。不得手改。

## 修改设置

设置结构在 `internal/settings/settings.go`。

新增用户设置时：

1. 在 `Settings` 增加字段。
2. 在 `Defaults` 增加默认值。
3. 在 `merge` 增加校验或迁移。
4. 在 `app.Preferences` 增加可空字段。
5. 在 `SetPreferences` 应用字段。
6. 在 `frontend/src/components/settings/` 中对应分区的组件里增加控件，并在 `settings/sections.ts` 增加搜索关键词。
7. 如果设置影响样式，在 `app/use-app-boot.ts` 应用 CSS 变量或属性。
8. 运行 `bun run generate`。
9. 增加设置加载和迁移测试。

字段缺失时的默认值要明确。布尔字段无法区分「未设置」和 `false` 时，使用 schema 版本迁移。

当前版本在 `settings.Version`。版本 1 的文件没有 `sendOnEnter`，加载时保持 `true`；版本 2 的文件没有 `palette`，加载时保持默认的暖砂；版本 6 之前的文件没有 `autoTitle`，加载时为开启。

## 修改 bridge

bridge 源码在 `internal/bridge/bridge.ts`。

1. 修改源码。
2. 递增 `internal/bridge/bridge.go` 的 `Version`。
3. 运行 bridge 测试。
4. 用真实 pi 测试相关命令。

`Ensure` 会写入新文件并删除旧的 `brandy-agent-bridge-*` 文件。版本不变时，旧文件可能被复用。

bridge 只注册 `brandy-agent-*` 名称。不得注册通用工具名或命令名。

## 修改前端 API

`frontend/src/lib/api.ts` 是页面和 IPC 之间的包装。

- 浏览器模式使用 mock 数据。
- mock 数据只能在开发构建中加载。
- 新增 mock 分支时，必须加 `import.meta.env.DEV` 或 `MOCK` 守卫。
- 生产构建不能包含 mock 数据。

新增用户可见文字时，用 `t()`。在 `frontend/src/lib/i18n.ts` 增加中文键。不得在模块顶层调用 `t()`。渲染时调用。

- `t()` 的参数类型是 `MessageKey`，即有中文条目的英文源串。没有中文条目的字符串会产生类型错误，`bun run check:web` 因此会报出缺失的翻译。
- 来自 pi 或 Go 的值（思考级别、资源来源、会话条目类型）经一张「值到键」的表进入 `t()`。表里没有的值原样显示，不传给 `t()`。
- 页面自己产生的错误携带键，例如 `lib/companion-avatar.ts` 的 `AvatarError`；页面显示 `t(err.key)`。Go 错误原样显示。
- 可访问名称、`alt` 文本和占位提示同样走 `t()`。数量或名称用占位符（`t("Remove {name}", { name })`），不拼接字符串。
- 日期和数字用 `i18n.ts` 的 `localeTag()` 格式化，不用浏览器语言；文案不得按 `getLocale()` 手写分支。
- `lib/i18n-coverage.test.ts` 在以下情况失败：条目在源码中从未使用；英文与中文的占位符不一致；手写语言分支；`aria-label`、`alt`、`title`、`label`、`description`、`placeholder` 中出现英文字面量。

显示项目名或文件名时用 `frontend/src/lib/paths.ts` 的 `pathName()`，不要按 `/` 切分。Windows 上 `\` 和 `/` 都是分隔符，盘符根和 UNC 根整体保留（`C:\`、`\\server\share`）；其他系统只认 `/`。Go 不再发送项目名，页面从路径得出。

## 调试

### 浏览器 UI

`bun run dev:web` 适合调试布局、样式和状态。mock 数据覆盖：

- 项目、会话和文件。
- 聊天流、代码块、Mermaid 和数学公式。
- 审批、信任、MCP、工作树和登录对话框。
- 设置修改，包括字号和发送键。

mock 数据不会发送真实模型请求。

### 真实 pi

`bun run dev` 使用真实 pi。测试时注意：

- pi 版本必须在 `1.6` 到 `2` 之间。
- 会话会写入 pi 的数据目录。
- 工具调用会真实执行。
- 测试项目不得包含重要数据。

### 真实 pi 测试

```sh
bun run test:real-pi
```

脚本在固定的最低版本和最新已测 pi 上运行真实 pi 测试，每个版本使用临时的 `HOME` 和 pi 档案，从不使用你的 pi。CI 在 `frontend` 任务中运行它。若要用你自己的 pi 运行单个测试：

```sh
BRANDY_AGENT_INTEGRATION=1 go test ./internal/agent -run TestStartAndInspectRealPi
```

详见[测试](./testing.zh.md#真实-pi-测试)。

### 日志和错误

- 应用启动错误写到标准错误。
- pi 进程崩溃时，界面显示最后一段 stderr。
- 设置中的诊断包含路径和版本，不包含 prompt 或凭据。
- 不得在代码中打印 prompt、凭据或完整会话内容。

## 代码约定

- 不伪造工具结果、审批结果或会话状态。
- 不静默吞错误。错误必须带上下文，并到达用户或错误处理器。
- pi 的会话、凭据、模型和信任文件只读。用户操作除外：删除会话、写 `mcp.json`。
- 新增路径检查时解析符号链接。
- 新增会话文件读取时设置字节上限。
- 新增列表时考虑虚拟化或上限。
- 新增设置时实现对应 UI，否则删除设置。
- 删除代码时同时删除绑定和生成文件。
- 文档边界：用户指南只写用户行为，开发文档写设计和证据。

## Pull request 与合并

以下规则适用于所有合入 `main` 的 PR，包括 Dependabot PR。

使用 [PR 模板](../.github/pull_request_template.md)记录文档变更、验证结果和未能验证的项目。

- 只用 **Squash and merge** 合并。squash 后的提交标题遵循 [`AGENTS.md`](../AGENTS.md) 的提交规则；不使用合并提交或 rebase 合并。
- PR 最新提交上的每个必需检查都通过后才能合并。被取消或跳过的运行不算通过，需要重新运行。必需检查来自 `.github/workflows/ci.yml`，每个 pull request 都会运行：
  - `go`
  - `frontend`
  - `windows-go`
  - `package-macos`
  - `package / windows`、`package / linux`（`ci.yml` 调用的 `.github/workflows/package.yml` 中的任务）
  - `install / windows (amd64)`、`install / windows (arm64)`、`install / deb (amd64)`、`install / deb (arm64)`、`install / rpm (amd64)`、`install / rpm (arm64)`（`.github/workflows/install.yml` 中的任务）
  - `cross-build (linux/amd64)`、`cross-build (linux/arm64)`、`cross-build (windows/amd64)`、`cross-build (windows/arm64)`、`cross-build (darwin/arm64)`、`cross-build (darwin/amd64)`
- `audit`（`.github/workflows/security.yml`）只在 PR 修改了 `go.mod`、`go.sum`、`package.json`、`bun.lock`、`scripts/pi-contract/`、`scripts/audit.sh`、`scripts/audit-allow.txt` 或 `security.yml` 本身时运行。运行时它也必须通过。它不能设为 GitHub 的必需状态检查：从不运行的必需检查会让其他 PR 一直等待。
- CI 测试的是 PR 与运行开始时的 `main` 合并后的结果。上次通过之后 `main` 有新提交时，先更新分支，等新一轮检查通过再合并。
- 合并后删除源分支。

### 仓库设置（管理员）

CI 工作流本身不会阻止合并。上述规则要由仓库管理员完成以下设置后才会强制执行；依赖它们之前先核对：

1. Settings → General → Pull Requests：只允许 squash 合并（取消勾选「Allow merge commits」和「Allow rebase merging」）。
2. Settings → General → Pull Requests：勾选「Automatically delete head branches」。
3. Settings → Rules → Rulesets（或 Branches → Branch protection rule）为 `main` 设置：
   - 合并前必须通过 pull request；
   - 要求状态检查通过，勾选「Require branches to be up to date before merging」，并添加上面列出的十八个检查（`go`、`frontend`、`windows-go`、`package-macos`、`package / windows`、`package / linux`、六个 `install / …` 和六个 `cross-build (…)`）。不要添加 `audit`；
   - 禁止强制推送和删除 `main`；
   - 分支保护也适用于管理员，与 `main` 的现行规则一致。

`scripts/release.sh` 直接把发布提交和标签推送到 `main`（见[发布](release.zh.md)）。直接推送到受保护的 `main` 需要为发布维护者明确配置绕过权限。运行发布脚本前先核对该权限；分支保护对管理员生效时，仅有管理员权限还不够。

## 构建本地应用

```sh
bun run build
open "build/darwin-arm64/brandy.app"
```

本机构建是 ad-hoc 签名。首次打开可能需要 Gatekeeper 放行。

跨平台构建、签名、更新密钥和发布步骤见[构建、签名与发布](./release.zh.md)。

## 相关文档

- [架构与数据流](./architecture.zh.md)
- [功能实现](./features.zh.md)
- [测试](./testing.zh.md)
- [常见陷阱](./pitfalls.zh.md)
- [决策记录](./decisions.zh.md)
