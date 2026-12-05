# Agent Note: Windows 命令名折叠与计划模式的写入表

Status: implemented

## Problem

#117：Windows 上 bash 工具运行在 Git Bash 中，它像 Windows 一样查找程序：不区分大小写，`git.exe`、`RM.EXE`、`npm.cmd` 都能运行。策略对 bash 一律按 POSIX 精确比较命令名，所以 `rg.exe --pre sh x .`、`git.exe push --force`、`SUDO ls` 不询问；正则规则（`\brm\s+…`、`\bgit\s+…`、`\bnpm\s+install`）也读不到 `rm.exe -rf x`、`git.exe reset --hard`、`npm.cmd install x`。计划模式调用的模块函数从不拿到平台，Windows 上的折叠也到不了计划模式。

#118：计划模式只建模命令单词、输出重定向和少数 git 子命令，不建模会写文件的选项和子命令：`sed --in-place`、`curl -o f`、`tar -xf`、`git config k v`、`git branch x`、`npm i`、`python3 -c` 都能在计划模式下运行。

## Decision

- **命令名规则。** `Names = "posix" | "windows"`，`namesOf(dialect, windows)`：PowerShell、`cmd` 和 Windows 上的 bash 用 `windows`，其余用 `posix`。`baseName` 在 `windows` 下按 `/` 和 `\` 截取最后一段，转小写并去掉 `.exe`、`.com`、`.cmd`、`.bat`。`Analysis.windows` 由 `analyzeShell(command, dialect, windows)` 记录，`Cmd.names` 在 `parseList` 的 `finish` 中设定，重新读取的文字共享同一个 `Analysis`。`walk`、`reread`、`shellAdditions`、`rgPrograms` 都按 `cmd.names` 查名。`winpty` 加入 `WRAPPERS`。
- **文字参数保持精确名称。** `textWords` 仍按 POSIX 名称判断；只要有一个命令单词折叠前后不同，就不返回任何文字单词。否则 `NICE.EXE echo "\sudo ls"` 会把 `NICE.EXE` 当包装命令、把带引号的单词当文字，丢掉提权询问。`WINDOWS_BASH_KEEP` 钉住这一点。
- **正则规则的第二遍。** `foldedNames` 把每个顶层命令单词（未加引号、加引号或转义的都算，带展开的跳过，折叠前后相同的跳过）替换为折叠后的名称并用空格补齐，偏移不变；POSIX 命令含续行时不折叠。`explain` 在这份文字上再跑一遍 `DANGEROUS_BASH` 和 `FORCE_PUSH`，命中没有证据。工作区外路径底线也读它（协调者决定 1：`rm.exe -rf /etc` 与 `rm -rf /etc` 得到同样的底线）。计划模式用 `planWrites(folded, null)`。
- **PowerShell 也走第二遍。** 方案 §4 要求 PowerShell 的 `npm.cmd install x` 得到 `destructive:package_change`，而这条是正则规则，只靠解析器折叠拿不到。所以第二遍对 PowerShell 的顶层命令单词同样生效。它只增加询问。
- **`planBlocks`。** `createPolicy` 返回 `planBlocks(name, command)`，内部调用 `isMutatingShell(command, dialect, windows)`；`tool_call` 改用它，旧的模块级调用删除。策略在审批开关检查之前创建，审批关闭时计划模式照常工作。
- **一个 spec 类型。** `WrapperSpec` 增加写入表字段（`attached`、`ends`、`stopAtOperand`、`oldStyle`、`singleDash`、`ignoreCase`、`abbrev`、`passThrough`、`code`、`writes`、`outputs`、`reads`、`exits`、`writeOperand`、`outputOperand`、`strict`、`stdin`、`modules`、`subs`、`otherSubs`、`by`、`check`），`WRAPPERS`、`RUNNERS`、`WRITERS` 共用；`walk` 忽略这些字段。`readArgs` 按语法读出选项、操作数和剩余单词，`specWrites` 按固定顺序判定：`check`；`code`/`writes`；`writeOperand`；`outputOperand`；`outputs`；`strict`；`reads`/`exits`/只输出到 stdout（放行）；`modules`；`subs`；`stdin`；`by`。`writeSpec(name)` 取 `WRITERS` 行、`python*`/`pip*`/shell 行，或带 `writes` 的 `WRAPPERS`/`RUNNERS` 行（`time`、`strace`、`ltrace`、`find`）。只有 sed 的脚本语法用函数（`sedWrites`、`sedScriptWrites`）；git 用 `gitPlanWrites`（`config`、`branch`、首个操作数的只读列表、`fetch` 的 `:` refspec、`--output` 及其缩写等），并入 `gitVerdict().mutating`。
- **匹配规则。** 接受缩写的程序（sed、tar、wget、strace、ltrace、GNU time、sort、shuf、pwsh、git），会写入或运行代码的选项按前缀匹配；放行的选项精确匹配，所以只读选项的缩写也拦截（`tar --li`）。spec 精确列出的名称不当作缩写（`tar --list` 不是 `--listed-incremental`）。按字母拦截的程序（curl 等），值字母表只能是真实集合的子集。
- **包管理器。** 一律用只读子命令的允许表：npm（接受缩写）、pnpm、pip、go、cargo、uv、poetry、deno、ruff、biome。yarn 和 bun 列出全部内置命令（`otherSubs: "run"`）：不是内置命令的单词是脚本或文件，与 main 一样运行（协调者决定 3、4）；脚本名之前有表外选项时按写入处理，因为它可能带值，`bun --cwd d install` 因此拦截。
- **解释器的界线。** 计划模式拦截命令行或 stdin 给出的代码（`-c`、`-e`、`-r`、`eval`、`-Command`、`-`、管道或 here-doc 进入解释器、不带参数的解释器），不拦截按路径运行的程序（`python3 x.py`、`npm test`、`go build`、`make`）。`python -m` 只对 `venv`、`ensurepip`、`compileall`、`pip`、`zipfile`/`tarfile` 的写入选项拦截，其他模块与 main 一样运行。
- **搜索词。** `Cmd.term`：从「普通」父命令（命令单词中没有 shell、`su`、`eval`、`cmd`，且这个带引号的单词不是父命令的命令单词）的带引号参数重新读取、不在替换中的命令。这样的命令只有一个单词时是搜索词，不查写入表（`find . -name "python3"`、`git log -S "yarn"`、`ssh host "yarn"`）。`env "yarn"`、`watch "yarn"`、`find . -exec "yarn" ;`、`bash -c "yarn"`、`echo $(yarn)` 仍按命令拦截。`FILE_COMMANDS` 保持原规则。
- **子命令前的选项。** 带 `subs` 的行列出各工具在子命令前的取值选项（npm `-w`/`--workspace`/`--prefix`/`-C`/`--loglevel`，pnpm `--filter`/`-F`/`--dir`/`-C`，go `-C`，cargo 的 `+工具链` 单词与 `--manifest-path`/`--config`/`-Z`，uv `--directory`/`--project`/`--python`，poetry `-C`/`--directory`/`-P`/`--project`）；子命令前出现行中未列出、且没有用 `=` 带值的选项时一律按写入处理，否则 `npm -w docs install` 会把 `docs` 读成子命令。
- **脚本运行器。** yarn、pnpm、bun 及其 `run` 子命令遇到非内置名称时，若该名称有写入行就按那一行读取剩余参数（`yarn prettier --write .` 拦截，`yarn prettier --check .` 运行），文件命令带参数时拦截，其余名称是脚本，照常运行。pnpm 与 yarn 一致使用 `otherSubs: "run"`。
- **git 的只读形式。** `tag` 列出模式、`stash list`/`show`、`apply --check`/`--stat`/`--numstat`/`--summary` 在计划模式下运行：`gitPlanReads` 把它们从 `gitVerdict().mutating` 中排除；`git_change` 正则命中只在整条输入是一个这样的 git 命令（`planGitRead`：唯一顶层命令、命令单词就是 `git`、无重定向/展开/替换）时才解释掉。这是计划模式相对 main 唯一放宽的地方。另加 `hash-object -w`、`write-tree`、`mktree`、`mktag`、`commit-tree`、`filter-branch`、`fast-import`、`unpack-objects`、`index-pack`、`pack-refs`、`lfs`（列出类除外）、`rerere`（`status`/`diff` 除外）和 `script`。
- 写入表只进入 `shellAdditions().mutating`，默认权限、自动授权、底线、风险代码和对照文件都不变。版本号 15 → 16。

## Alternatives considered

**在 `walk` 中折叠后直接用于文字参数。** 会把 `NICE.EXE echo "\sudo ls"` 中的引号单词当文字，丢掉 main 的询问。

**为每个程序写一个函数。** 第一版方案如此；审查要求统一为一个 spec 类型，只有 sed 的脚本语法表达不了。

**拦截 `npm test`、`npm run`、`yarn <脚本>`、`bun <文件>`。** 与 main 的行为不一致，计划模式会挡住探索时常用的测试命令；协调者决定保持 main 的行为，作为限制写进文档。

## Consequences

- 已接受的误拦截（失败即安全）：`find . -name "-delete"`、`node x.js -e`、`sed 's/[/]/x/' f`、`awk '$3 > 100' f`（main 已拦截）、`git log -S "chmod 644"`、`rg -t ts "curl -o"`、`git merge-file -p`（main 的 `git_change` 正则本来就拦截）、只读选项的缩写。
- 仍会运行（文档「计划模式的边界」和 ADR-026 列出）：编码或间接的代码、通过配置或选项运行的程序（`git -c core.fsmonitor=…`、`rsync -e`、`~/.curlrc`）、`curl -T`、`curl -w '%output{f}'`、`wget -b`、按路径运行的脚本与工具（`make`、`go build`、`cargo build`、会同步环境的 `uv run`）、`eslint --cache`。
- 写文件的 PowerShell cmdlet（`Set-Content`、`Remove-Item`、`New-Item` 等）由 #119 按动词表拦截，见[计划模式拦截 PowerShell 与 Windows 写入程序](./2026-12-03-powershell-plan-writers.md)。
- Windows 上 Git Bash 的查找规则（大小写、`.cmd`/`.bat`/`.com`）来自 MSYS2 的行为，未在 Windows 上实测；折叠只增加询问，最坏情况是对不会运行的写法误询问。
- `bun scripts/policy-diff.ts` 对旧对照和 main 的 `bridge.ts` 都是 0 处丢失代码，对照文件保留（P-081）；计划模式与 main 相比，只有上面列出的 git 只读形式放宽。
