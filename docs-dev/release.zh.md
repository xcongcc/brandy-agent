# 构建与发布

[English](release.md) | 简体中文

`VERSION` 记录本地构建版本和初始发布线。包名标识和可执行文件名使用 `brandy-agent`，应用窗口显示 `brandy`。应用标识为 `org.brandy-agent.desktop`。新应用不是其他安装的原地更新，不迁移其数据。

## 本地构建，不上传

```sh
bun install --frozen-lockfile
bun run check
BRANDY_AGENT_VERSION=$(cat VERSION) ./scripts/release.sh build
```

产物位于 `build/`。本地构建不能上传。`bun run build` 使用同一套检查，为当前平台打包。检查安装包内的名称、应用标识、版本、可执行文件和许可声明。用空档案和兼容的 pi 启动。通过一次源码构建不代表所有安装器和架构都已验证。

打包脚本在签名前生成 `THIRD_PARTY_NOTICES.md`，包括 Vite 打入应用的依赖、CSS 和素材声明，以及各桌面目标用到的 Go 依赖。缺少许可文本，或遇到未经审查的许可类型、Go 模块时，打包会停止。更新依赖时，核对实际许可条款和需要附带的声明，不要只为通过构建而加例外。

## 准备更新签名

没有项目公钥和更新源时，应用不会启用更新。签名发布使用本项目专用的密钥对。`scripts/update-keygen.sh` 接收仓库外一个尚不存在的绝对目录。将私钥存入发布密钥库，不得提交或记录在日志中。工作流读取仓库变量 `BRANDY_AGENT_UPDATE_PUBLIC_KEY` 和密钥 `MYGO_UPDATER_PRIVATE_KEY`。本地构建可以通过 `MYGO_UPDATER_PRIVATE_KEY_FILE` 读取私钥文件。

通过 `BRANDY_AGENT_UPDATE_GITHUB` 选择本项目的 GitHub 发布仓库，或用 `BRANDY_AGENT_UPDATE_URL` 指定单独维护的更新源。GitHub 工作流只使用当前仓库。不得复用其他产品的更新源或密钥。配置生产环境前，用临时密钥和测试源验证签名更新。macOS 的应用签名和公证与更新签名是两回事。更新下载完整归档，不使用增量包。

## 候选版本

`0.1.0-rc.2` 这样的候选版本只用来生成草稿，测试正式版本的安装包。它不在变更日志中单独成节，也不发布。版本号只能是 `X.Y.Z` 或 `X.Y.Z-<预发布标识>`，发布脚本拒绝构建元数据（`+...`）。

1. 在 `main` 的中英变更日志中写好正式版本的段落（`## 0.1.0`）。
2. 推送标签（`git tag v0.1.0-rc.2 && git push origin v0.1.0-rc.2`）。Release 工作流为它构建并核验草稿；用 `./scripts/release.sh verify 0.1.0-rc.2` 检查。
3. 需要下一个候选版本时，先修好 `main`，再推送下一个编号。不要移动或复用候选标签。
4. 正式发布时在 `main` 上显式指定版本：`BRANDY_AGENT_VERSION=0.1.0 ./scripts/release.sh publish`。`publish` 拒绝候选版本。候选标签不算发布，建议版本和变更日志范围都忽略它们，但仍应显式指定版本。

候选版本的更新说明由 `scripts/release.sh build` 处理。mygo 把与版本号完全一致的变更日志段落签入每份更新清单，因此遇到带 `-` 后缀的版本时，脚本把基础版本的段落写到 `.cache/release-notes/CHANGELOG.md`，标题换成候选版本，再通过 `BRANDY_AGENT_UPDATE_CHANGELOG` 交给 `mygo.config.ts`。`CHANGELOG.md` 没有基础版本段落时，构建停止。正式版本直接使用 `CHANGELOG.md`。

mygo 用包管理器的版本格式命名 Linux 安装包（`brandy-agent_0.1.0~rc.2_amd64.deb`、`brandy-agent-0.1.0~rc.2-1.x86_64.rpm`）。发布暂存步骤把它们复制成下载表链接的 SemVer 文件名。Windows 文件版本资源只保留数字部分（`0.1.0.0`），版本字符串保留完整的候选版本号。

## 获得授权后发布

1. 确认维护者的 SSH 身份。将 `BRANDY_AGENT_RELEASE_ACTOR` 设为预期的 GitHub CLI 登录名，将 `BRANDY_AGENT_RELEASE_REPO` 设为 `OWNER/brandy-agent`。脚本核对实际登录名，并要求 Git `origin` 的拉取和推送地址都指向预期仓库。
2. 在中英变更日志中加入相同版本。继续之前检查实际构建产物的文件名和许可声明。
3. 只在获准推送和发布时运行 `./scripts/release.sh publish <版本>`。脚本执行完整检查，推送 `main` 和标签，等待对应工作流，检查该标签的草稿产物，再发布。
4. `./scripts/release.sh verify <版本>` 只核对已有草稿，不做修改。它校验资产摘要，并检查每份更新清单是否指向对应平台和架构的归档。

工作流先构建各平台产物，不上传到 Releases。它核对包内的许可声明是否与源文件和生成文件一致，并用项目公钥验签。上传任务检查产物的版本、提交和摘要，再生成一份涵盖更新清单的 `SHA256SUMS`。远端标签必须指向已验证的提交，上传只写入已核验的草稿。刚创建的草稿在 GitHub 上可能短暂返回 404 或尚未出现在列表中，因此上传任务新建草稿后会对这两种情况重试，总计约 15 秒；其他错误或已有草稿返回 404 都立即失败。已上传的同内容资产会保留；内容不同时，使用新版本或经授权更正草稿。这些检查不能证明安装器或更新在目标机器上运行成功。

下载表在 [scripts/release-notes-header.md](../scripts/release-notes-header.md)，链接必须与 mygo 的实际产物一致。发布前逐个目标检查安装包、应用内的更新源和公钥，以及随包分发的许可证。
