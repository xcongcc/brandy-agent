# 构建与发布

[English](release.md) | 简体中文

`VERSION` 记录本地构建版本和初始发布线。包名标识和可执行文件名使用 `brandy-agent`，应用窗口显示 `brandy`。应用标识为 `org.brandy-agent.desktop`。新应用不是其他安装的原地更新，不迁移其数据。

## 本地构建，不上传

```sh
bun install --frozen-lockfile
bun run check
BRANDY_AGENT_VERSION=$(cat VERSION) ./scripts/release.sh build
```

产物位于 `build/`。本地构建不能上传。`bun run build` 使用同一套检查，为当前平台打包。`build` 由两步组成，两步也可以单独运行：`release.sh web` 构建前端、检查崩溃探针并生成许可声明；`release.sh package [mygo build 参数]` 让 mygo 用这些产物打包并签名，不运行 npm 代码，缺少 `web` 的产物时报错退出。检查安装包内的名称、应用标识、版本、可执行文件和许可声明。用空档案和兼容的 pi 启动。通过一次源码构建不代表所有安装器和架构都已验证。

打包脚本在签名前生成 `THIRD_PARTY_NOTICES.md`，包括 Vite 打入应用的依赖、CSS 和素材声明，以及各桌面目标用到的 Go 依赖。缺少许可文本，或遇到未经审查的许可类型、Go 模块时，打包会停止。更新依赖时，核对实际许可条款和需要附带的声明，不要只为通过构建而加例外。

## 准备更新签名

没有项目公钥和更新源时，应用不会启用更新。签名发布使用本项目专用的密钥对。`scripts/update-keygen.sh` 接收仓库外一个尚不存在的绝对目录。将私钥存入发布密钥库，不得提交或记录在日志中。工作流读取仓库变量 `BRANDY_AGENT_UPDATE_PUBLIC_KEY` 和密钥 `MYGO_UPDATER_PRIVATE_KEY`。本地构建可以通过 `MYGO_UPDATER_PRIVATE_KEY_FILE` 读取私钥文件；两者都设置时 `release.sh` 优先用文件，所以发布工作流在私钥文件存在时拒绝签名。

通过 `BRANDY_AGENT_UPDATE_GITHUB` 选择本项目的 GitHub 发布仓库，或用 `BRANDY_AGENT_UPDATE_URL` 指定单独维护的更新源。GitHub 工作流只使用当前仓库。不得复用其他产品的更新源或密钥。配置生产环境前，用临时密钥和测试源验证签名更新。macOS 的应用签名和公证与更新签名是两回事。更新下载完整归档，不使用增量包。

## 发布安排

发布时间由维护者决定（[#86](https://github.com/xcongcc/brandy-agent/issues/86)）。目前没有候选版本计划。`main` 的 CI 通过不代表已获得发布授权。下文的发布检查和实机验收要求仍然适用。

## 候选版本

仅在维护者明确授权候选版本时，才执行以下流程。`0.1.0-rc.2` 这样的候选版本只用来生成草稿，测试正式版本的安装包。它不在变更日志中单独成节，也不发布。版本号只能是 `X.Y.Z` 或 `X.Y.Z-<预发布标识>`，发布脚本拒绝构建元数据（`+...`）。

1. 在 `main` 的中英变更日志中写好正式版本的段落（`## 0.1.0`）。
2. 推送标签（`git tag v0.1.0-rc.2 && git push origin v0.1.0-rc.2`）。Release 工作流为它构建并核验草稿；用 `./scripts/release.sh verify 0.1.0-rc.2` 检查。
3. 需要下一个候选版本时，先修好 `main`，再推送下一个编号。不要移动或复用候选标签。
4. 正式发布时在 `main` 上显式指定版本：`BRANDY_AGENT_VERSION=0.1.0 ./scripts/release.sh publish`。`publish` 拒绝候选版本。候选标签不算发布，建议版本和变更日志范围都忽略它们，但仍应显式指定版本。

候选版本的更新说明由 `scripts/release.sh package`（因而也由 `build`）处理。mygo 把与版本号完全一致的变更日志段落签入每份更新清单，因此遇到带 `-` 后缀的版本时，脚本把基础版本的段落写到 `.cache/release-notes/CHANGELOG.md`，标题换成候选版本，再通过 `BRANDY_AGENT_UPDATE_CHANGELOG` 交给 `mygo.config.ts`。`CHANGELOG.md` 没有基础版本段落时，构建停止。正式版本直接使用 `CHANGELOG.md`。

mygo 用包管理器的版本格式命名 Linux 安装包（`brandy-agent_0.1.0~rc.2_amd64.deb`、`brandy-agent-0.1.0~rc.2-1.x86_64.rpm`）。发布暂存步骤把它们复制成下载表链接的 SemVer 文件名。Windows 文件版本资源只保留数字部分（`0.1.0.0`），版本字符串保留完整的候选版本号。

## 获得授权后发布

1. 确认维护者的 SSH 身份。将 `BRANDY_AGENT_RELEASE_ACTOR` 设为预期的 GitHub CLI 登录名，将 `BRANDY_AGENT_RELEASE_REPO` 设为 `OWNER/brandy-agent`。脚本核对实际登录名，并要求 Git `origin` 的拉取和推送地址都指向预期仓库。
2. 在中英变更日志中加入相同版本。继续之前检查实际构建产物的文件名和许可声明。
3. 只在获准推送和发布时运行 `./scripts/release.sh publish <版本>`。脚本执行完整检查，推送 `main` 和标签，等待对应工作流，检查该标签的草稿产物，再发布。
4. `./scripts/release.sh verify <版本>` 只核对已有草稿，不做修改。它校验资产摘要，并检查每份更新清单是否指向对应平台和架构的归档。

工作流先构建各平台产物，不上传到 Releases（见[发布工作流](#发布工作流)）。它核对包内的许可声明是否与源文件和生成文件一致，并用项目公钥验签。对 Windows 和 Linux 安装包，它还逐字节核对载荷与同一目标的更新归档文件完全一致（deb 和 rpm 还核对可执行位；7z 解出 NSIS 安装器时不保留文件权限），并检查 Debian 和 rpm 元数据（包名、版本、架构、GTK 3 和 WebKitGTK 4.1 依赖，以及 rpm 摘要）。上传任务检查产物的版本、提交、更新公钥和摘要，再生成一份涵盖更新清单的 `SHA256SUMS`。远端标签必须指向已验证的提交，上传只写入已核验的草稿。刚创建的草稿在 GitHub 上可能短暂返回 404 或尚未出现在列表中，因此上传任务新建草稿后会对这两种情况重试，总计约 15 秒；其他错误或已有草稿返回 404 都立即失败。已上传的同内容资产会保留；内容不同时，使用新版本或经授权更正草稿。上传前，`install` 任务在干净的 Windows runner 以及 `ubuntu:24.04`、`fedora:45` 容器中安装并卸载每个 Windows 和 Linux 安装包。这些步骤都不启动应用、不应用更新，所以不能证明应用或更新在目标机器上运行成功。macOS 磁盘映像只核对许可声明，不做安装。

下载表在 [scripts/release-notes-header.md](../scripts/release-notes-header.md)，链接必须与 mygo 的实际产物一致。发布前逐个目标检查安装包、应用内的更新源和公钥，以及随包分发的许可证。

## 发布工作流

`.github/workflows/release.yml` 在推送 `v*` 标签或从标签手动运行时执行。各任务如下：

1. `guard` 拦下不是从版本标签启动的运行。在分支上手动运行会在这里失败，后续任务全部跳过。
2. `quality` 以只读权限、不带任何 secret 调用标签所在提交的 `ci.yml`。全部 CI 任务（包括 `package-macos`）通过后 `build` 才开始。发布提交不经 PR 检查直接进入 `main`，候选版本标签也可能打在任意提交上，这一步覆盖了这两种情况。
3. `web` 与 `quality` 并行。它安装 npm 依赖并运行 `release.sh web`，不带 secret，只把 `frontend/dist` 和 `THIRD_PARTY_NOTICES.md` 作为 `brandy-web` 制品交给下一步。
4. `build` 依赖 `quality` 和 `web`，以 `signing: release` 调用 `.github/workflows/package.yml`，每个平台运行一次。它按名字把 `MYGO_UPDATER_PRIVATE_KEY` 传给该工作流，其他任务都拿不到私钥。打包任务不运行 npm 代码：不安装依赖，不执行 `bun run`，不恢复 Go 或 Bun 缓存。它从 `brandy-web` 只复制 `frontend/dist` 和许可声明文件，建一个空的 `node_modules`，让 Bun 无法在导入时安装包，然后运行 `release.sh package`。只有这一步拿到 `MYGO_UPDATER_PRIVATE_KEY`，且 `MYGO_UPDATER_PRIVATE_KEY_FILE` 已设置时这一步失败。随后 `release-bundles.ts stage` 检查安装包，并把验签所用的公钥记入 `verified.json`。
5. `install` 依赖 `build`，对 `brandy-release-*` 安装包调用 `.github/workflows/install.yml`（见下文），不带 secret。
6. `upload` 依赖 `build` 和 `install`，是唯一能写仓库的任务。`verified.json` 中的公钥不是 `BRANDY_AGENT_UPDATE_PUBLIC_KEY` 时它拒绝上传。

CI 在每次变更时以 `signing: disposable`、不带任何 secret 为 Windows 和 Linux 调用同一个 `package.yml`（检查名 `package / windows` 和 `package / linux`）。打包任务随即生成一对只存在于该任务中的更新密钥，再运行与发布相同的 `release.sh package` 和 `release-bundles.ts stage`。版本号是 `<VERSION>-ci.<运行编号>`，这是任何发布都不会使用的预发布版本，所以 `CHANGELOG.md` 必须有 `VERSION` 对应的小节（`release.sh publish` 会同时写入两者）。暂存的安装包以 `ci-package-windows` 和 `ci-package-linux` 上传，保留三天。随后 CI 对它们调用 `install.yml`（六个 `install / …` 检查）。

`.github/workflows/install.yml` 在干净的机器上逐个安装 Windows 和 Linux 安装包，检查后再移除：NSIS 安装器在 `windows-latest`（amd64）和 `windows-11-arm`（arm64）上用 `scripts/install-check.ps1` 检查；deb 包在 `ubuntu:24.04` 容器中、rpm 包在 `fedora:45` 容器中用 `scripts/install-check.sh` 检查，两者都分别运行在 `ubuntu-latest`（amd64）和 `ubuntu-24.04-arm`（arm64）上。容器里没有 runner 镜像预装的库。

Windows 检查静默安装到带空格的目录，逐字节比对已安装文件与更新归档（外加 `Uninstall.exe`），检查可执行文件的版本资源、「设置 > 应用」条目、开始菜单快捷方式以及静默安装不建桌面快捷方式，然后按「设置 > 应用」启动卸载程序的方式运行 `Uninstall.exe /S`。检查验证启动器的退出码，并给临时 `Un.exe` 两分钟退出。CIM 查询的超时以整秒设置，最后一次查询可能在两分钟后才返回。即使超时返回的结果没有子进程，检查也会失败。Windows 任务另有 15 分钟的超时。检查只跟踪父进程 ID 等于启动器 PID、创建时间在启动器存续期间的子进程。检查用 PID 和创建时间共同识别子进程，排除被复用的 PID，不打开子进程句柄。进程名和父进程 ID 均匹配、但无法读取创建时间时，检查失败。最后确认条目、快捷方式和整个安装目录都已删除。两项 Windows 任务均先运行 `scripts/install-check-uninstall.test.ps1`，用模拟的进程和清理数据验证检查逻辑。

Linux 检查用 `apt-get`（不装推荐包）或 `dnf`（不装弱依赖）安装，所以声明的依赖必须足够；逐字节并连同可执行位比对 `/opt/brandy-agent` 与更新归档；用 `desktop-file-validate` 检查桌面条目，检查图标，确认 `ldd` 找得到每个库；rpm 还运行 `rpm -V`；然后 purge 或移除，确认文件已删除。任何步骤都不启动应用：这证明安装包能安装和卸载，不证明应用能运行。

容器是 `ubuntu:24.04` 和 `fedora:45`，各自固定到其多架构索引的摘要。每次发布前，发布维护者确认两者仍是受支持的版本；有更新的 Ubuntu LTS 或 Fedora 版本，或其中之一到达生命周期终点时，在普通 PR 中更新 `install.yml` 里的标签和摘要（`docker buildx imagetools inspect <镜像>:<标签>` 会打印索引摘要）。发布依赖 GitHub 的 `windows-11-arm` 和 `ubuntu-24.04-arm` runner：其中之一不可用时，发布停在 `install`。

用一次性密钥签名的安装包进不了发布：发布构建拒绝私钥文件，`upload` 只接受仓库变量中的公钥。

`scripts/workflows.test.ts`（由 `bun run check` 和 CI 运行）在以下情况失败：有 action 没有固定到提交 SHA；`build` 不再依赖 `quality` 和 `web`；私钥出现在 `build` 的 `secrets` 和 `package.yml` 中 `release.sh package` 步骤之外的地方；`package.yml` 加入了 npm 代码或缓存恢复；一次性密钥步骤可能在 `signing: disposable` 之外运行；发布 `build` 以外的调用方以 `release` 签名或传入 secret；`upload` 缺少公钥或不再依赖 `install`；`install` 不再在 `build` 之后安装 `brandy-release` 安装包；CI 不再安装自己的安装包；`install.yml` 使用了 secret。它还会按每种签名模式和私钥组合实际运行签名步骤的脚本。不要给 `package.yml` 加安装或依赖步骤。

私钥在场时仍会运行的内容：mygo、Go 工具链、本仓库的 Go 代码及其 Go 模块依赖（mygo 会运行应用来生成 TypeScript 客户端）、解析 `mygo.config.ts` 的 Bun，以及各平台的签名和打包工具。因此 `mygo.config.ts` 只从 `mygo-cli` 导入类型；运行时导入 npm 包会让发布构建以 `Cannot find package` 失败。Go 依赖由 `go.sum` 锁定，并由 `bun run audit` 扫描。mygo 把整个环境（包括私钥）传给这些子进程，上游修改见 [#95](https://github.com/xcongcc/brandy-agent/issues/95)。

不要在发布标签上手动启动 CI（`gh workflow run ci.yml --ref v…`）。它与发布中 `quality` 的调用共用并发组，会把后者取消；随后 `build` 和 `upload` 跳过，草稿不变。等这次多余的运行结束后，用 `gh run rerun <id>` 或 `./scripts/release.sh publish`（它会重跑被取消的运行）重新发布。

发布运行比单独的 CI 慢：它先跑完整个 CI（包括 CI 打包及其安装检查），`build` 不使用 Go 缓存编译，`install` 还要在 `upload` 前安装发布安装包。
