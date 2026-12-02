# Agent Note: 自动授权模式与 AI 判断

Status: implemented

## Problem

#50 的第三档：由 AI 判断被默认规则标记的工具调用能否直接执行，高风险、无法判断或判断不可用时交给用户。#24 的前两部分（可测试的统一策略入口、结构化审批标记）是它的前提：自动授权需要完整的风险清单来决定底线，对话框需要显示翻译后的说明，而原实现只返回第一条英文原因，并靠匹配英文选项文字识别审批。

## Decision

- `createPolicy(…).classify(name, input)` 是唯一的策略入口，返回全部风险代码（默认权限据此询问）和底线代码（自动授权据此不交给判断），不再在第一条命中时返回。路径模块和平台可注入，测试在 Linux 上用 `path.win32` 覆盖盘符、UNC 和反斜杠相对路径；shell 路径片段的识别也加入了这三类，所以默认权限在 Windows 上对 `Remove-Item C:\x` 和 `/tmp/x` 的处理一致。
- 底线代码与 ADR-026 的表一致。PowerShell 的提权和下载执行写进了默认规则（`destructive:privilege`、`destructive:remote_script`），`git push -uf` 这类短选项组也算强制推送；这几处让默认权限比以前多问，是有意的。shell 规则对 bash 和 PowerShell 一视同仁，因为默认规则本来就是这样；方案表中 `system`、`fork_bomb`、`force_push` 只写了 bash。
- 判断只发工具名、命令或 JSON 输入、风险代码、工作区、操作系统和最后一条用户消息。工具调用字段超过 2 KB 直接询问（`too_long`），从不判断被截断的命令；用户消息和工作区是上下文，在 UTF-8 字符边界截到 1 KB 并加 `[truncated]`。被标记的编辑一定在底线上，所以编辑内容不会发出。
- 回答必须恰好是三个键的 JSON，`allow` 只在 `low` 时生效；其他一律询问。失败映射为 `timeout`、`no_model`、`unavailable`（附 `error`/`length`/`empty`/`invalid`），对话框显示对应说明。运行被停止时返回 `Cancelled.`，不弹对话框，即使判断已放行。
- AI 放行存在独立的内存表里，按 grant key 缓存，每次切换模式和 `session_start` 清空；用户的「本会话内允许」不受影响。相同 key 的判断共享一个进行中的请求。用一个随模式切换递增的计数器保证切换前开始、切换后完成的放行只作用于本次调用，不进缓存。
- 每次 AI 放行（含缓存命中）追加 `brandy-agent-approval` 自定义条目，前端在 `entry_appended` 和重新读取时都按 `toolCallId` 挂到工具卡片上，显示「已自动授权」标记。标记放在卡片标题按钮之外，避免按钮嵌套。
- 审批对话框标题为 `brandy-agent:approval` 加一行 JSON。`DialogDock` 删除了按选项文字识别审批的正则；没有标记的 select 一律按普通问题显示。
- 权限按钮在自动授权下只显示图标（半填充盾牌），与默认权限一致：只有从不询问的完全权限在工具栏里显示名称，所以输入框阈值不需要重新测量。
- 测试入口：`createBridge(pi, { path, platform, judgeTimeoutMs })`；pi 加载的默认导出不带参数。

## Alternatives considered

**按方案原文让 `Set-Content ./out.txt` 走到判断。** 默认规则不标记工作区内的 PowerShell 写入，静默调用在任何模式下都不判断；测试改为断言它不在底线上且静默执行，并另用 `npm install` 证明被标记的 PowerShell 命令会走到判断。

**用 bun 的假定时器测试 8 秒超时。** `AbortSignal.timeout` 不受假定时器影响；改为注入 5 ms 的超时，由 abort 事件驱动，不靠 sleep。

## Consequences

- 判断的用量不计入会话用量，用户指南和数据页写明了发送内容和计费。
- 推理模型不理会 `minimal` 时可能以 `length` 失败，每次都附说明询问。
- 设置版本不变：`merge` 原本只接受已知模式，加入 `auto` 后旧文件不会有它。
