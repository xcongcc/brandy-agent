# Agent Note: 审批规则按 shell 单词补漏（#71）

Status: implemented

## Problem

#71：提权、下载执行、强推规则是读取原始文字的正则，漏掉了 `\sudo`、`"sudo"`、`/usr/bin/sudo`、`pkexec`、`. <(curl …)`、`curl … | python3`、`git -C . push -f`、`git push --mirror` 和 Windows 的 `$env:USERPROFILE` 路径，又对 `git push origin feature-fix`、`git commit -m 'fix: su bug'` 误报。

## Decision

- 失败即安全的并集：main 的正则规则原样在原始命令上运行；解析器（`analyzeShell`）只增加风险代码；正则命中只有在解析器给出三种证据之一（message、git、comment）且满足前提条件时才去掉，并列在 `explain().suppressed` 中。三轮安全审查后定稿，最早「用解析规则替换正则」的方案因七处回归被否决。
- `git push --delete`/`-d`/`:ref`/`--prune`、`git checkout -f|-m|--patch`、`git restore <文件>` 只在默认权限下询问，不进自动授权底线；`--mirror` 进底线。
- 不加引号的 `.` 只在命令位置使 message 证据失效：作为参数时它是当前目录（`grep -rn sudo .`），作为命令时才运行文件。
- 冻结对照 `internal/bridge/testdata/policy-9fa6481.ts` 只被测试导入，更新方法见 P-081。

## Consequences

- 仍然读取引号中文字的其他正则规则（`git commit -m "rm -rf build"` 会询问）留作后续 issue。
- 静态分析的局限（变量、别名、函数、`GIT_*` 覆盖等）写在 ADR-026。
