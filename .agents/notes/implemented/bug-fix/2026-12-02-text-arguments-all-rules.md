# Agent Note: 文字参数证据扩展到其余规则，checkout 按路径询问（#75）

Status: implemented

## Problem

#75：#74 之后，递归删除、系统、`dd`、递归改权限、软件包安装规则仍然读取引号中的文字，`git commit -m "rm -rf build"`、`grep -rn "shutdown" src` 等不会执行的文字也会询问。#74 审查还发现 `git checkout <路径>` 不带 `--` 时会覆盖未提交修改却不询问。

## Decision

- message 证据扩展到这六条规则，前提与 #74 相同（单条字面命令，命令单词就是 `echo`/`printf`/`grep`/`rg` 或 `git commit|tag`）。`remote_script`、`fork_bomb` 和说明中的 git 命中保持不去掉。
- 文字命令通过自身选项执行文字时没有证据：`printf -v`（数组下标求值，main 上已有的绕过）、`rg --pre`/`--pre-glob`/`--hostname-bin`。
- git 子命令接受长选项唯一前缀：破坏性选项按前缀匹配，允许表精确匹配。修复了 main 上 `reset --har`、`clean --for`、`push --del`/`--pru`/`--mir`/`--force-w`、`-C . restore --staged --work` 的绕过。
- `git checkout` 带参数却没有分支选项时询问（含 `git checkout main`），因为策略看不到引用和文件；`git checkout -`、`@{-N}`、`git switch` 和带分支选项的切换保持静默。这推翻了 #74 把 `git checkout main` 列为静默的协调者设计选择，不是负责人决定。`git switch -f`/`-m`/`--discard-changes` 询问。
- 计划模式另外拦截 `git branch -f/-m/-c`（含长选项和缩写）。
- 冻结对照换成本次修改后的策略；PR 列表用 `scripts/policy-diff.ts` 生成。

## Alternatives considered

**把不带分支选项的 `git checkout main` 当作分支切换。** 策略无法区分引用和文件路径；直接放行可能漏掉覆盖未提交修改的操作。

## Consequences

- 默认权限下切换到已有分支要用 `git switch` 才不询问。
- 计划模式曾按原始正则拦截 `grep -rn shutdown src`、`echo "rm -rf x"`，已由 #111 处理，见[计划模式读取文字参数](./2026-12-02-plan-mode-text-and-stash.md)。
