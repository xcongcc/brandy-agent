# 信任、审批与计划模式

三个功能控制不同范围：

| 功能 | 控制范围 |
|---|---|
| 项目信任 | 是否加载项目级 pi 资源，以及 brandy 是否在项目中运行 Git |
| 审批 | 单次工具调用是否放行 |
| 计划模式 | 当前会话是否允许修改 |

三者都不能替代系统隔离。

## 项目信任

pi 可以加载项目级资源。这些资源可能包含可执行代码：

- `.pi/settings.json`
- `.pi/mcp.json`
- `.pi/extensions`
- `.pi/skills`
- `.pi/prompts`
- `.pi/themes`
- `.pi/SYSTEM.md`
- `.pi/APPEND_SYSTEM.md`
- 项目根目录或上级目录中的 `.agents/skills`

第一次打开包含这些资源的项目时，brandy 显示信任对话框。


对话框列出检测到的资源。检查路径和内容后，选择：

- 「信任项目」：pi 加载这些资源。
- 「不信任」：pi 跳过这些资源。

brandy 读取 pi 的信任记录，但不会写入。brandy 的决定保存在自己的设置中。

信任项目后，如果其资源发生变化，例如新增扩展或编辑了技能文件，brandy 会以「项目资源已变化」再次询问，并列出当前资源。在你再次信任之前，pi 不加载项目资源。brandy 代你做的修改（例如添加项目 MCP 服务器）不会再次询问。选择不信任的项目保持不信任。

已有会话保持启动时的信任状态。改变信任后，关闭会话并重新打开。

同一个决定也允许 brandy 为「更改」、差异、还原、暂存、提交和「工作树」运行 Git。项目位于 Git 仓库中时，对话框会写明该仓库；对链接工作树或子模块，还会写明存放其 Git 设置的目录。在「更改」或「工作树」中点击「检查信任」时，即使文件夹没有 pi 资源也会打开对话框，并说明信任只允许 brandy 在这里运行 Git。见[数据、安全与隐私](/reference/data#git-与不受信仓库)。

只信任你确认过的项目。扩展和技能可以影响模型行为，扩展还可以运行代码。

## 审批

审批决定单次工具调用是否执行。

每个会话都有一个权限模式：

| 模式 | 行为 |
|---|---|
| 默认权限 | 下文的 Smart 检查标记调用时询问：破坏性命令、敏感文件，以及工作区外的 shell 命令、编辑或写入 |
| 自动授权 | Smart 未标记的调用直接执行。被标记的调用由会话模型做一次 AI 判断，决定直接执行还是询问你。部分调用始终询问，见[自动授权](#自动授权) |
| 完全权限 | 不显示内置审批 |

### 选择模式

输入框中「计划」旁的盾牌按钮显示当前会话的模式。默认权限和自动授权下只显示盾牌（自动授权为半填充盾牌），指向它可看到模式名称；完全权限下会同时显示「完全权限」。点击后选择「默认权限」「自动授权」或「完全权限」。

- 切换对会话的下一次工具调用生效，运行中也一样。已经打开的审批对话框保留原来的问题，你的选择决定那一次调用。
- brandy 把模式保存在会话文件中。重启后会话保持该模式，会话的分叉或克隆也以该模式开始。
- 每次选择「完全权限」都需要确认。取消则保持当前模式。「默认权限」和「自动授权」立即生效。
- 在空白输入框上选择时，模式用于你的第一条消息开启的对话。

设置 → 审批 →「新会话的默认模式」决定新会话以哪个模式启动：默认权限、自动授权或完全权限。在这里选择「完全权限」同样需要确认。修改默认值不会改变已有会话。还没有保存模式的会话使用打开时的默认值，并在下一条消息时保存。

内置审批关闭时（见[其他 guard 扩展](#其他-guard-扩展)），按钮显示为划线盾牌，指向它可看到「审批已关闭」或「其他防护」，不能切换。

完全权限和自动授权都不改变计划模式和项目信任，也都不是沙箱：工具以你的账户权限运行。

### 自动授权

自动授权下，Smart 未标记的调用与默认权限一样直接执行。对 Smart 标记的调用，brandy 询问会话当前的模型：这次调用是否低风险、是否符合你的请求。模型只能放行或交给你确认，不会拒绝调用。

- **直接执行**：模型回答「放行」且风险为低。工具卡片显示「已自动授权」标记和模型给出的理由，指向它可看到全文。理由是模型的原话，不会翻译。本会话中之后的相同调用（同一工具、同一命令；扩展工具则是同样的输入）不再重新判断，直接执行并显示同样的标记。
- **询问你**：模型回答「询问」，或回答「放行」但风险为中或高。审批对话框会显示它给出的风险和理由。
- **附说明询问你**：无法完成判断。对话框会说明原因：判断超时（8 秒）、没有选择模型、命令过长无法判断（超过 2 KB）、模型提供方返回错误，或回答被截断、为空、格式不符合要求。brandy 不会重试，也不会改变模式。
- **停止**：判断进行中你停止了运行时，这次调用直接取消，不弹出对话框。

以下调用在自动授权下始终询问你，不经过 AI 判断：

| 始终询问 | 例子 |
|---|---|
| 提升权限 | `sudo`、`doas`、`su`、`pkexec`、`run0`、`runas`、`gsudo`，也包括 `\sudo`、`"sudo"`、`/usr/bin/sudo` 这类写法，以及由 `rg --pre sudo` 运行；PowerShell `Start-Process -Verb RunAs` |
| 运行下载的脚本 | `curl … \| sh`、`curl … \| python3` 等解释器、`sh -c "$(curl …)"`、`bash <(curl …)`、`. <(curl …)`、`eval "$(curl …)"`、PowerShell `iex (irm …)` |
| 系统与磁盘命令 | `mkfs`、`shutdown`、`reboot`、`dd if=` |
| fork 炸弹 | `:(){ :\|:& };:` |
| 强制推送 | `git push --force`、`--force-with-lease`、`-f`、`git push origin +main`、`git push --mirror`，Git 选项写在前面时也算（`git -C <dir> push -f`） |
| 凭据与密钥 | 命令、编辑、读取或搜索涉及任何敏感文件或凭据文件夹 |
| 修改项目之外的内容 | 编辑或写入工作区外的文件、带工作区外路径的修改类 shell 命令，以及任何带工作区外路径的 PowerShell 命令 |

在自动授权下，提到项目之外路径的搜索仍会直接询问你，例如 `grep -rn rm /etc`。

因此 AI 判断只会看到被标记的 shell 命令和扩展工具；编辑内容和文件内容不会发给它。

每次判断时，brandy 以数据形式向会话模型多发一次请求，内容包括：

- 工具名称和命令，或扩展工具的 JSON 输入（至多 2 KB，更长的调用改为询问你）；
- Smart 标记这次调用的原因；
- 工作区路径和操作系统；
- 你最近一条消息的文字，至多 1 KB（更长时截断并标注 `[truncated]`）。

文件内容、更早的消息、图片和工具结果都不会发送。请求发给会话模型的提供方，它本来就会收到你的对话。费用由你的提供方计费，这部分用量不计入会话用量显示。每次被标记的调用会有短暂延迟。

审批对话框打开时切换模式不会关闭它：你的选择仍决定这一次调用，新模式从下一次调用起生效。已经开始的判断按开始时的模式完成。每次切换都会清除之前的 AI 放行记录，切回自动授权后会重新判断。在对话框中选择「本会话内允许」是你的决定，切换模式后仍然有效。

自动授权是便利功能，不是安全边界。模型可能判断错误，也可能被命令中的文字误导，所以上表中的调用始终询问。

### Smart 检查什么

Smart 检查以下情况：

- 破坏性的 shell 命令，例如递归删除、强制 Git 操作、修改系统、安装软件包。安装软件包包括 npm 的简写（如 `npm i`、`npm isntall`）、`pnpm i`、`bun i` 和 `bun a`，以及命令中任意位置的全局安装（`-g`、`--global`、`--location=global`、`npm -g i x`、`yarn global add`）。移除软件包与安装一样询问（`npm uninstall x`、`npm rm x`、`pnpm rm x`）。改动整台电脑或你个人配置的命令按整机安装询问：`npm link`、`pnpm link`、`bun link`、`yarn link`，全局移除（`npm uninstall -g x`），`npm config set`（pnpm 和 yarn 同样），`corepack enable`、`corepack install -g`、`pnpm env use --global`、`pnpm setup`、`bun upgrade`，设置 `npm_config_global`、`npm_config_location` 或 `npm_config_prefix` 的命令，以及 `pip`、`pipx`、`uv tool`、`brew`、`cargo`、`gem`、`go install`、`deno install -g`、`volta`、`nvm` 的安装。加引号或转义不改变结果：`npm "i" -g x`、`"npm" i -g x`、`n\pm i -g x`、`"rm" -rf build`，以及 PowerShell 中的 `& "npm" i -g x`、`Start-Process npm 'i -g x'`，都和不加引号的写法一样询问，放在 `command`、`env`、`npx`、`bunx` 后面也一样。Smart 读不出程序名时（`$PM i -g x`），只要后面的单词像包命令或 `-r -f` 就询问。`npm ci` 不询问：它安装锁文件中列出的内容，并像 `npm run` 一样运行项目自己的脚本。它还会运行锁文件中各依赖的安装脚本；npm 12 默认阻止这些脚本，除非你允许，更早的 npm 版本会运行它们。强制 Git 操作包括 `git reset --hard`、`git clean -f`、`git checkout -f`（以及 `--merge`、`--ours`、`--theirs`）、`git checkout <文件>`、`git restore <文件>`、`git switch -f`（以及 `-m`、`--discard-changes`）、删除远程分支（`git push --delete`、`git push origin :分支`、`--prune`），以及 `git stash drop` 和 `git stash clear`。`git reset --har` 这类缩写选项同样算。Smart 无法区分分支名和文件名，所以不带分支选项的 `git checkout <名称>` 都会询问，例如 `git checkout main`；用 `git switch main` 切换分支不会询问。
  改写或删除本地历史不询问：`git rebase`、`git commit --amend`、`git branch -D`/`-f` 和 `git tag -d` 都可以通过 `git reflog` 或 Git 打印的 id 撤销；`git stash pop` 无法干净应用时会保留 stash。被丢弃或清空的 stash 无法再列出，所以这两个操作会询问。
- 通过选项运行其他程序的命令：带 `--pre`、`--pre-glob` 或 `--hostname-bin` 的 `rg`。
- shell 命令中工作区外的路径，包括绝对路径、`../` 相对路径和 `$HOME` 路径。在 Windows 上，`$env:USERPROFILE`、`${env:USERPROFILE}` 和 `%USERPROFILE%` 开头的路径按主目录路径处理。
- 编辑或写入工作区外的文件。
- shell 命令、编辑和写入涉及的敏感文件，例如 `.env`、SSH 私钥、npm 和 PyPI 凭据、`auth.json`。
- 读取、搜索和列出（`read`、`grep`、`find`、`ls`）敏感文件或 `~/.ssh`、`~/.aws`、`~/.gnupg`，以及指向敏感文件的 `grep` glob，例如 `.env*` 或 `id_*`。
- 对主目录或其上级目录执行 `grep`，因为搜索会进入 `~/.ssh`、`~/.aws` 和 `~/.gnupg`。glob 的目录部分排除了这些目录时不询问，例如 `src/**/*.ts`。用 `ls` 列出主目录不询问。
- `~/.brandy-agent/agent` 中 pi 的凭据文件：`auth.json`、`models.json` 和 `mcp.json`。对 `~/.brandy-agent/agent` 或其上级目录执行 `grep` 时会询问，除非 glob 不可能匹配这些文件，例如 `*.md`。该目录中的技能、提示词和包不询问，用 `ls` 列出该目录也不询问。
- 名称像修改类工具的扩展工具。

读取工作区外的文件不会询问，除非目标是敏感文件。pi 会从工作区外读取技能和文档。

Smart 按单词读取 shell 命令。整条命令只是一个普通命令时（没有 `;`、`&&`、`|`、重定向、`$`、反引号、注释、通配符，开头也没有 `NAME=value`），可以确定某些单词不会被执行：

- 提交或标签说明：`git commit -m 'fix: su bug'`、`git tag -m 'su' v1`；
- `echo`、`printf`、`grep`、`rg` 的参数：`echo sudo`、`grep -rn shutdown src`、`echo "run npm install first"`。`printf -v` 以及带 `--pre`、`--pre-glob` 或 `--hostname-bin` 的 `rg` 除外，它们可以执行收到的内容；
- 子命令前没有 Git 选项的 `git push`、`git restore` 的选项，以及用 `--track`、`-t`、`-b`、`-B`、`--orphan` 或 `--detach` 切换分支的 `git checkout` 的选项：`git push origin feature-fix`、`git push --follow-tags`、`git push --force-if-includes`、`git checkout --track origin/x`、`git restore --staged f`。其他带选项的 `git checkout`（例如 `git checkout --quiet .`）可能覆盖文件，仍然询问。

这些单词不触发提权、递归删除、系统与磁盘、递归改权限、软件包和 Git 检查：`git commit -m "rm -rf build"` 不询问，而 `echo x; rm -rf build` 会询问。其他情况一律按原有检查处理，所以 `git push origin main && ls -f`、`echo sudo | sh`、`ls # needs sudo` 仍然询问。其他带引号的参数按命令读取，所以 `bash -c 'sudo ls'`、`ssh host "sudo reboot"` 会询问。PowerShell 命令始终按原有检查处理。在 Windows 上，bash 工具（Git Bash）和 PowerShell 中的命令名不区分大小写，带不带 `.exe`、`.cmd`、`.bat` 都算，所以 `git.exe push --force` 和 `RM.EXE -rf x` 与 `git push --force`、`rm -rf x` 一样会询问。

在 bash 工具中，`--` 之后的全局选项是传给脚本的，所以 `npm test -- -g update` 不询问；`npm run update -g` 会询问。

Smart 是启发式规则。它不覆盖所有命令。它不跟踪别名、shell 函数、花括号展开（`{npm,i,-g,x}`）、放在变量里的选项（`npm i $flags x`），也不知道脚本或 `package.json` 脚本会运行什么；已经让安装变成全局的 npm 配置（含 `global=true` 的 `.npmrc`）它也读不到。安装器清单并不完整，例如 `winget`、`scoop`、`choco` 不询问。脚本解释器可以绕过命令检查，例如：

```sh
python3 -c "open('file.txt', 'w').write('x')"
```

需要强边界时，使用容器、虚拟机、受限用户或 pi 自己的隔离能力。

### 审批对话框


对话框显示：

- 工具名称。
- 命令或文件路径。
- Smart 标记这次调用的全部原因。
- 自动授权下：始终询问的原因，或 AI 判断的结论。
- 下列选项。「在此项目中始终允许」只对部分命令显示，见[始终允许](#始终允许)。

选项：

| 选项 | 结果 |
|---|---|
| 只允许这一次 | 本次调用放行 |
| 本会话内允许 | 相同操作在本会话内不再询问 |
| 在此项目中始终允许 | 在此项目中，本会话和之后的会话都不再询问这条完全相同的命令 |
| 拒绝 | 阻止调用，并把结果返回给模型 |

brandy 不会自动拒绝。没有你的选择，请求会保持等待。读屏软件会播报请求（「需要审批：允许 bash？」）；除非你正在别处输入，焦点会移到请求上，但从不落在选项上，所以误按的 Enter 不会批准。按 Esc 把焦点移回输入框，请求继续等待。

### 始终允许

**在此项目中始终允许**会保存一条包命令，使它在此项目中不再询问，新会话也一样。只有同时满足以下条件时才会出现：

- 你在 brandy 中信任了该项目，或 pi 的信任记录批准了它，且之后项目资源没有变化。没有 pi 资源、你也从未信任过的文件夹不算。
- 调用是 `bash` 或 PowerShell 命令。编辑、读取、搜索和扩展工具从不保存。
- 整条命令用 npm、pnpm、yarn 或 bun 在项目中添加、安装或移除软件包，例如 `npm install`、`pnpm add -D typescript` 或 `yarn remove left-pad`。命令中只有注册表中的包名（可带版本），以及让更改留在项目内的选项，例如 `-D` 或 `--save-dev`。`npm i` 这类简写不会被保存，请写 `npm install`。

其他命令每次都会询问，在任何模式下都不会被保存。包括任何触及项目之外的命令，即使只是在那里读取（`ls /etc`、`cat ~/.netrc`）；全局安装（`npm install -g`、`yarn global add`）；为整台电脑安装或改动整台电脑（`pip install`、`brew install`、`cargo install`、`npm link`、`npm config set`、`corepack enable`）；`remove` 以外的移除写法（`npm uninstall x`）；命令的加引号写法（已保存的 `npm install x` 不覆盖 `npm "install" x`）；来自路径（包括以 `.` 开头的版本，如 `x@..`）、URL 或 Git 仓库的包；以 `.tgz`、`.tar` 或 `.tar.gz` 结尾的包名或版本（npm 会从文件安装它们）；带 `*` 的版本（shell 会按文件名展开它，不写版本即可）；发布；以及与其他命令连在一起的包命令（`npm install && …`）。brandy 始终询问的调用也不会被保存：提权、下载的脚本、系统和磁盘命令、fork 炸弹、强制推送、凭据和密钥、递归删除、破坏性 Git 命令、递归修改权限，以及通过选项运行其他程序。每次使用已保存的命令时，brandy 都会重新检查这一点。

已保存的命令只匹配同一项目文件夹中完全相同的文本：`npm install` 不覆盖 `npm install left-pad`、末尾带空格的 `npm install `，也不覆盖其他项目或子文件夹中的 `npm install`。已保存的命令运行时会做它当时要做的一切，例如 `npm install` 会运行 `package.json` 中的软件包脚本。

「设置 → 审批 → 始终允许的命令」按项目列出已保存的命令。**移除**删除一条，**全部移除**删除所有。更改从下一次调用起生效，已打开的对话也一样。不再信任某个项目后，它保存的命令在之后启动的会话中不再生效；正在运行的会话在关闭前仍会使用它们。

brandy 把这些命令保存在其数据文件夹中的 `approvals.json`；在 macOS 和 Linux 上只有你的账户可以读写。如果文件无法读取、已损坏，或其他用户可以读取或写入，brandy 一条都不应用，在每个对话中提示一次，并在「设置 → 审批」中显示原因。**重置已保存的授权**会把旧文件作为备份保留在旁边，并新建一个空列表。

### 其他 guard 扩展

`~/.brandy-agent/agent/settings.json` 的 `packages` 列出 `cc-safety-net` 或 `@juicesharp/rpiv-permissions` 时，brandy 会检测到它们。npm 来源按包名匹配，不看版本。Git URL 和本地路径按最后一段路径匹配。写了 `extensions: []` 的条目不算。已安装但未列出的文件，以及名称相近的其他包，都不会被检测到。

brandy 无法判断列出的 guard 是否已在运行中的会话里生效。

检测到其他 guard 时，brandy 默认关闭内置审批。两个 guard 同时启用时，你会看到两次提示。

你可以在设置中强制启用 brandy 审批。两个 guard 同时启用时，每个工具调用可能询问两次。

「使用 brandy 审批」只对修改之后启动的会话生效。已打开的会话沿用启动时的设置，关闭后重新打开才会应用修改。分叉或克隆已打开的会话时，新会话在原会话的进程中运行，沿用原会话的设置。权限模式只在启用审批时启动的会话中生效；要为已打开的会话启用审批，请关闭后重新打开。

## 计划模式

计划模式把会话切换为只读探索。


开启方式：

1. 点击输入框下方的「计划」。
2. 按钮显示「计划中」，表示计划模式已开启。

计划模式会：

- 把 pi 的活动工具限制为只读工具。
- 阻止编辑和写入文件。
- 阻止常见的修改类 shell 命令，例如 `git push`（包括 `git -C <dir> push`）、`git stash`、`git rm`、`mv`、`cp`，包括出现在其他命令中（`echo $(touch f)`）或写成 `/bin/mv` 的情况；阻止写入文件的输出重定向，以及 Smart 标记为破坏性的所有命令。`rg --pre` 会被阻止。
- 阻止选项或子命令会写文件或运行代码的命令：
  - `sed -i`（也包括 `--in-place`），或带 `w`、`e` 的 `sed` 脚本；
  - `dd of=`、除 `-t`/`tf` 外的 `tar`、除 `-l` 外的 `unzip`、`zip`、除 `-t` 外的 `cpio`、除 `--dry-run`/`--list-only` 外的 `rsync`、除 `--dry-run` 外的 `patch`；
  - `curl -o <文件>`，以及除 `-O -` 和 `--spider` 外的 `wget`；
  - `sort -o`、`shuf -o`、`uniq <输入> <输出>`、除 `-c`/`-t`/`-l` 外的压缩程序（`gzip`、`xz`、`zstd`、`bzip2`）、`split`、`csplit`、`mktemp`；
  - `chmod`、`chown`、`install`、`rmdir`、`unlink`、`shred`、`mkfifo`、`find -delete`、`strace -o`、`time -o`；
  - 不只是检查的格式化和修复工具：`gofmt -w`、`go fmt`、`prettier --write`、`eslint --fix`（以及 `eslint -o <文件>`）、`stylelint --fix`、`black`（`--check`/`--diff` 除外）、`ruff check --fix`、`ruff format`（`--check` 除外）、`rustfmt`、`cargo fmt`（`--check` 除外）、`clang-format -i`、`biome … --write`、`deno fmt` 和 `bun fmt`（`--check` 除外）；
  - 读取和运行脚本之外的包管理命令：`npm i`、`npm exec`、`npx`、`pnpm add`、不带参数的 `yarn`、`yarn add`/`dedupe`/`pack`/`version`/`link`/`publish`/`npm publish`/`import`/`patch`/`create`/`cache clean`/`global add`/`constraints --fix`/`dlx`/`exec`、`bun add`/`exec`/`publish`/`patch`/`upgrade`/`unlink`/`repl`/`x`/`dedupe`/`prune`、`bun build --outdir`/`--outfile`；
  - 工具链变更：`pip install`、`python -m venv`/`pip`/`ensurepip`/`compileall`、`go get`、`go mod tidy`、`go install`、`cargo add`/`install`/`fix`/`update`、`uv add`/`sync`/`lock`/`pip install`、`uvx`、`poetry add`/`install`/`lock`；
  - 通过包管理器运行的格式化或修复工具：`yarn prettier --write .`、`yarn run eslint --fix .`、`bun run prettier --write .`、`npx prettier --write .`；
  - 子命令前带有 brandy 不认识的选项的包管理命令，因为这个选项可能把子命令当作自己的值（`npm --foo test`）；`npm -w docs install`、`pnpm --dir d install`、`go -C d mod tidy` 这类已知选项照常读取；
  - 会写入的 Git 命令：`init`、`clone`、`config <键> <值>`、`branch <名称>`、`worktree add`、`remote add`、写入本地分支的 `fetch`、`bundle create`、`gc`、`hash-object -w`、`write-tree`、`filter-branch`、`fast-import`、`lfs pull`/`install`/`track` 等、`rerere` 等；
  - `script <文件>`；
  - 通过命令行或 stdin 交给解释器的代码：`python3 -c`、`node -e`、`perl -e`、`pwsh -Command`、`cat x.py | python3`。

  仍然允许：`sed -n`、`tar -t`、`unzip -l`、`gzip -c`、不带 `-o` 的 `sort`、`git config --get`、`git branch`、`git fetch`、`git tag -l`、`git stash list`/`show`、`git apply --check`/`--stat`、`npm ls`/`view`、`yarn prettier --check .`，以及与之前一样的脚本运行命令：`npm test`/`npm run`、`yarn <脚本>`/`yarn run`、`pnpm <脚本>`/`pnpm run`、`bun <脚本或文件>`/`bun run`/`bun test`、`go test`/`run`/`vet`/`build`、`cargo build`/`test`/`run`/`check`/`clippy`、`uv run`、`poetry run`、`make`。它们仍可能写文件，见[计划模式的边界](#计划模式的边界)。
- 在 Windows 上按 Smart 的方式读取命令名：`git.exe push`、`TOUCH f`、`sed.exe -i` 会被阻止。
- 在 PowerShell 中，阻止修改文件或系统状态的 cmdlet：`Set-Content`、`Add-Content`、`Out-File`、`Clear-Content`、`Remove-Item`、`New-Item`、`Copy-Item`、`Move-Item`、`Rename-Item`、`Set-ItemProperty`/`New-ItemProperty`（包括注册表）、`Export-Csv`、`Expand-Archive`、`Invoke-WebRequest -OutFile`、`Start-Process`，以及动词表示修改的任何 cmdlet（`Set-`、`New-`、`Remove-`、`Install-`、`Stop-` 等），连同它们的别名（`del`、`ri`、`ni`、`md`、`copy`、`move`、`ren`、`sc`、`sp`、`start` 等），出现在 `$x =` 之后、`{ … }` 中或 `&` 之后也一样。还会阻止 `ForEach-Object Delete`（`% Delete`、`MoveTo`、`CopyTo` 等）；`[IO.File]::WriteAllText` 以及其他 `[IO.File]`/`[IO.Directory]` 写操作，和 `[IO.Compression.ZipFile]::ExtractToDirectory`；以及 `cmd /c del` 和其他 `cmd` 文件命令。带 `-WhatIf` 的 cmdlet 可以运行。`Get-*`、`Select-String`、`Test-Path`、`Measure-Object`、`Format-*`、`Out-String`、`Write-Output`、`Set-Location` 可以运行。
- 在所有 shell 中阻止只读形式以外的 Windows 程序：`reg`（`reg query` 除外）、带修改的 `icacls`、`cipher`（不带参数或 `/c` 除外）、`bcdedit`（`/enum`、`/v` 除外）、`schtasks`（`/query` 除外；`/run` 和 `/end` 也会被阻止）、`sc.exe`（`query`、`qc`、`queryex` 等除外）、`fsutil`（查询形式和 `fsinfo` 除外）、`robocopy`（只带 `/l` 时除外）、`xcopy`（`/l` 除外）、`attrib +x`/`-x`、`setx`、`takeown`、`mklink`、`format`、`diskpart`、`msiexec`、list/search/info 以外的 `winget`/`choco`/`scoop`，以及 `certutil -urlcache`/`-decode`/`-encode`。
- 重定向到 `/dev/null`，或在 PowerShell 中重定向到 `$null` 或 `NUL`，不写文件，可以运行（`ls 2>/dev/null`、`Get-Item x 2>$null`）。打印的文字可以运行：bash 中的 `echo "rm -rf x"` 和 PowerShell 中的 `Write-Host "rm x"`。
- 允许按 Smart 的文字读取方式（见 [Smart 检查什么](#smart-检查什么)）命中只在文字中的 `grep`、`rg`、`echo` 或 `printf` 命令，例如 `grep -rn "rm -rf" src`、`echo "rm -rf x"`，以及带引号的搜索词只是一个文件命令名的搜索，例如 `git log -S "rm"`、`find . -name "cp"`。其他带引号的参数按命令读取，所以 `git log -S "touch f"` 会被阻止。带重定向（`grep x src > out`、`echo x >| f`）或位于复合命令中时会被阻止。
- 让模型先输出计划。

关闭计划模式后，pi 恢复原来的工具集合。

计划模式的状态保存在会话中。重新打开会话时，brandy 会恢复计划模式。

[从「更改」面板发起的审查](/guide/changes#review)在一次运行中使用同样的只读规则：编辑、写入以及上面列出的命令会被直接阻止，不会询问；只读工具集合以外的工具一律阻止；只读命令仍按会话的权限模式处理。这些规则在那次运行结束时才解除，而不是在 pi 给出结论时解除；重新打开会话时不会恢复。

### 批准计划 {#approve-a-plan}

模型写完计划后，输入框上方会出现「计划已就绪」卡片：

- **批准并开始**：关闭计划模式，并让模型在同一对话中执行计划。对话中开始执行的位置会显示「计划已批准，开始执行。」。此后按会话的权限模式（默认权限、自动授权或完全权限）照常处理。
- **编辑计划…**：在批准前打开计划进行审阅。见[批准前审阅计划](#review-a-plan-before-approving)。
- **继续规划**：把光标移到输入框。输入需要修改的地方，模型的下一条回复就是新的计划，卡片会改为提供这一份。
- **退出计划模式**：关闭计划模式，不开始执行。这份计划的卡片不会再出现。

卡片出现时读屏软件会播报「计划已就绪」；卡片不抢焦点。点击「批准并开始」或「退出计划模式」后，焦点移到输入框。

模型仍在工作、有请求待处理或有排队消息时，卡片会等待。如果卡片出现后计划有了变化，brandy 会提示并保持计划模式；查看最新的计划后再批准。

#### 批准前审阅计划 {#review-a-plan-before-approving}

**编辑计划…** 会打开一个显示计划原文的对话框。在 pi 开始之前，你可以：

- **修改计划。** 修改、增加或删除步骤。对话中 pi 写的计划回复保持原样；修改后的计划会作为一条新消息随批准一起发送，并告诉 pi 按它执行。
- **添加实现备注**，例如「保持公开 API 不变」或「先补测试」。
- **选择实现所用的模型。** 列表与模型选择器相同。选择其他模型时，会在批准前为此对话切换模型，效果与在模型选择器中选择它相同，因此它也会成为新对话的默认模型。如果 pi 无法切换到该模型，brandy 会显示错误，且不会批准任何内容：计划模式保持开启，卡片仍然保留。

对话框中的 **批准并开始** 会带着你的修改批准。如果什么都没改，效果与卡片上的按钮完全相同。Enter 换行，没有用于批准的快捷键。按 Esc 或「取消」会关闭对话框而不批准；只要还是同一份计划，你的修改会保留，再次点 **编辑计划…** 可以继续编辑。每个对话各自保留自己的修改。新的计划从它自己的原文开始。

带审阅的批准之后，对话中「计划已批准，开始执行。」下方会显示你的备注，以及一行 **修改后的计划**，展开即可看到你批准的计划。如果对话框打开期间计划不再等待批准（例如来了一个请求），「批准并开始」不可用并说明原因；你的修改会保留。

如果批准后没有开始执行（例如无法连接模型），计划模式已经关闭。可以重新开启计划模式，或让模型按计划继续。

批准计划不会让执行更安全。批准后的运行与其他运行权限相同；计划模式不是沙箱。

### 计划模式的边界

计划模式是工作流保护，不是安全边界。

命令检查基于规则，未知扩展工具可能不受限制。计划模式拦截的是无意的修改，不是有意绕过它的命令。以下情况仍会运行：

- **编码或间接的代码：** 由 shell 解码的文字（`printf '\x74ouch f' | (sh)`）；读取 `/dev/stdin` 或进程替换的解释器（`python3 /dev/stdin <<<'…'`、`bash <(echo 'touch f')`）；从管道接收输入的 `xargs sh -c '…' {}`。
- **通过配置或选项运行的程序：** `git -c core.fsmonitor='touch f' status`、`git fetch --upload-pack='touch f' origin`、`git grep -O'sh -c "touch f"' x`、Git 别名（`git co`）；`rsync -e 'sh -c …'`、`--rsh`、`--rsync-path`；`~/.curlrc`、`~/.wgetrc`。
- **传输和附带文件：** `curl -T file u` 上传（`-T`、`file:` 地址）；`curl --ssl-sessions f`、`curl -w '%output{f}'`；`wget -b`（写入 `wget-log`）、`wget --hsts-file f`。
- **按路径运行的脚本和工具：** `python3 x.py`、`npm test`、`npm run build`、`make`、`go test`、`go build`、`cargo build`，以及会先同步环境（写入 `uv.lock` 和 `.venv`）的 `uv run`。`eslint --cache` 会写入 `.eslintcache`。计划模式只阻止通过命令行或 stdin 给出的代码。
- **计划模式不读取的 PowerShell 代码：** 实例方法（`(Get-Item f).Delete()`、`$sw.WriteLine()`）、`Add-Type` 的 C# 代码、COM 对象、`Invoke-CimMethod`/`Invoke-WmiMethod`、存放在变量中的命令或脚本块（`& $cmd`），以及运行时拼出来交给 `Invoke-Expression` 的字符串。
- **不在表中的其他程序，** 例如 `git pack-objects`，以及由 `RIPGREP_CONFIG_PATH` 这类配置重定向的输出。

需要严格只读时，使用只读文件系统、容器或受限账户。

### 与其他 plan 命令共存

如果项目已经安装了其他 plan 命令，brandy 会显示那个命令。

点击「计划」时，brandy 把该命令插入输入框，不会控制内置计划模式。

## Markdown 图片

会话中的 Markdown 图片会直接加载，包括 `http(s)` 远程地址。

模型输出或导入的会话可能引用远程图片。加载图片会产生网络请求，可能暴露 IP 地址，也可能访问本机服务。

链接仍然只有点击后才会打开。`data:` 和 `file:` 图片被渲染器阻止。

这是有意的行为，原因见仓库中的 ADR-019。需要严格网络边界时，请使用沙箱。

## 下一步

- [模型与登录](/guide/models)：登录提供商。
- [设置](/guide/settings)：修改默认权限模式和通知。
- [故障排查](/reference/troubleshooting)：解决信任和审批问题。
