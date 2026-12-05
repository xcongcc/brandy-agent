# Agent Note: 计划模式读取文字参数，`rg --pre` 与 `git stash drop|clear` 询问（#111、#113）

Status: implemented

## Problem

#111：计划模式不带证据直接运行原始模式，默认权限会运行的 `grep -rn "shutdown" src`、`echo "rm -rf x"` 在计划模式下被拦截。审查还发现计划模式放行真实写入：`echo x >|f`、`echo x >&f`（重定向正则漏掉）、`echo $(touch f)`、`/bin/mv a b`、`ls|tee f`（文件命令正则以 `(^|\s)` 为界）。#113：`rg --pre <程序>` 本身不询问，`rg --pre=doas x .` 绕过提权底线；`git stash drop|clear` 丢弃 stash 却不询问。

## Decision

- 计划模式用 `planWrites()`：`MUTATING_BASH`（`DANGEROUS_BASH` 加四条带 id 的计划模式规则）的命中只有 message 证据能解释，按每条规则自己的证据种类，所以文字中的 `destructive_git`、`remote_script`、`fork_bomb` 命中仍拦截。
- 工作区外路径底线不变，仍读原始模式（协调者决定 1）：`grep -rn rm /etc` 计划模式放行，自动授权仍直接询问。不降低任何底线，所以不换冻结对照（决定 2），PR 用 `policy-diff` 列出全部新增询问（0 个去掉）。
- 输出重定向由解析器判断：`Cmd.writes` 标记写入文件的 `>`、`>>`、`>|`、`>&文件`、`&>`、`<>`，描述符复制和关闭（`2>&1`、`>&-`）不算。计划模式据此拦截，底线也据此增加 `outside_write`（只增不减）。
- 计划模式把 `touch`/`mkdir`/`mv`/`cp`/`rm`/`ln`/`tee`/`truncate` 作为命令单词时拦截，不论位置，条件是后面带参数或由 `xargs` 这类包装命令运行。PR 审查发现无条件拦截会挡住 `git log -S "rm"`、`find . -name "cp"`、`which "rm"` 这类搜索：带引号的单个命令名被按命令重新读取，而这些命令不带参数时会失败，裸 `tee` 不写文件。复审又发现 `find . -exec "rm" {} +`、`parallel "rm" ::: f`、`ionice "rm" f` 由程序补上参数，于是用 `RUNNERS` 表扩展单词遍历：`find`/`fd` 的执行选项、`parallel`、`ionice`、`chrt`、`taskset`、`flock`、`setsid`、`unbuffer`、`caffeinate`、`systemd-run`、`runuser`、`watch`、`nsenter`、`unshare`、`chroot`、`busybox`、`fakeroot`、`strace`、`ltrace`。这类程序之后的文字命令仍把带引号的单词按代码读取，保证只增不减。
- 新风险代码 `destructive:option_runs_program`（只在默认权限询问，无底线，与 `xargs`、`sh -c` 一致）：`rg` 带 `--pre`、`--pre-glob`、`--hostname-bin`。选项指定的程序按命令单词的名称检查提权，`sudo`/`doas` 等进入 `privilege` 底线。
- `git stash drop|clear` 归入 `destructive:destructive_git`，子命令只从第一个参数精确读取。`stash pop`、`rebase`、`commit --amend`、`branch -D`/`-f`、`tag -d` 保持静默：可从 reflog 或 git 打印的 id 恢复，`pop` 冲突时保留 stash。

## Alternatives considered

**无条件拦截文件命令单词。** 这会误拦仅把命令名当作搜索词的只读操作。

## Consequences

- 计划模式与底线对带工作区外路径的文字命令有意不一致，记在 ADR-026。
- 接受的误拦截（失败即安全，`PLAN_BLOCKS` 固定）：`git log -S "touch x"`（非文字命令中带参数的带引号文件命令）和 `rg -t ts "a>|b" src`（非文字参数中带引号的 `>|`）。
- 遗留：`printf -v 'a[$(touch f)]' 1`（单引号代码，main 上同样放行）、与文字命令同名的别名和函数、`RIPGREP_CONFIG_PATH`、`rg -z` 的解压程序、解释器。
