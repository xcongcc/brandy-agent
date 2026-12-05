# Agent Note: 审批规则按 shell 单词补漏（#71）

Status: implemented

## Problem

#71：提权、下载执行、强推规则是读取原始文字的正则，漏掉了 `\sudo`、`"sudo"`、`/usr/bin/sudo`、`pkexec`、`. <(curl …)`、`curl … | python3`、`git -C . push -f`、`git push --mirror` 和 Windows 的 `$env:USERPROFILE` 路径，又对 `git push origin feature-fix`、`git commit -m 'fix: su bug'` 误报。

## Decision

- 失败即安全的并集：main 的正则规则原样在原始命令上运行；解析器（`analyzeShell`）只增加风险代码；正则命中只有在整条输入是一个由字面单词组成的简单命令、且解析器给出两种证据之一（message、git）时才去掉，并列在 `explain().suppressed` 中。最早「用解析规则替换正则」的方案因七处回归被否决；PR #74 第一版的三种证据（含注释）可作用于复合命令的一部分，被审查用 `${…}` 引号、回车、`$SHELL`、通配符、`awk`、`&&` 和 `GIT_*` 环境变量全部攻破，于是收窄为现在的形式。
- 现在静默的命令只有：`git push origin feature-fix`、`git push -u origin feat-x`、`git push --follow-tags`、`git push --force-if-includes`、`git checkout --track origin/x`、`git restore --staged f`、`git commit -m 'fix: su bug'`、`git tag -m 'su' v1`、`echo sudo`、`grep -rn sudo .` 这一类单条字面命令；`git push origin main && ls -f` 和注释中的命中照旧询问。`git checkout` 只有带 `--track`、`-t`、`-b`、`-B`、`--orphan` 或 `--detach` 时才算无害：复审发现 `git checkout --quiet .` 这类只带表内选项和路径的命令会覆盖文件。
- `git push --delete`/`-d`/`:ref`/`--prune`、`git checkout -f|-m|--patch`、`git restore <文件>` 只在默认权限下询问，不进自动授权底线；`--mirror` 进底线。
- 冻结对照 `internal/bridge/testdata/policy-<sha>.ts` 只被测试导入，更新方法见 P-081。

## Alternatives considered

**用解析规则替换正则。** 直接替换造成七处回归，因此保留原始正则，由解析器补充。

## Consequences

- 其他正则规则读取引号中文字的问题由 #75 解决，见[文字参数证据扩展到其余规则](./2026-12-02-text-arguments-all-rules.md)。
- 静态分析的局限（变量、别名、函数、`GIT_*` 覆盖等）写在 ADR-026。
