# Agent Note: 打开和关闭的会话使用同一条标题规则

Status: implemented

## Problem

#57 和 #58 是同一个根因：前端把显示标题存进 `ChatSession.name`，与 pi 的显式会话名称混在一起。

- 新对话存字面量 `"New chat"`，发送第一条消息后仍显示它，中文界面也显示英文；关闭后列表显示第一条用户消息。
- 扩展调用 `pi.setSessionName("")` 清除名称时，`session_info_changed` 分支用 `event.name || cur.name` 保留旧名称；关闭后列表回落到第一条用户消息。
- 分支显示未翻译的字面量 `"Forked chat"`；Go 的 `applyState` 只在名称非空时更新，分支路径不含重命名时 `refreshInfo` 返回旧名称。
- Go 的 `Transcript.Name` 自带第一条用户消息回落，前端分不清显式名称和回落值；摘要在既无名称也无文字时用英文 `"Untitled session"`。

## Decision

负责人选定的规则：显式名称，其次第一条用户消息（按文件顺序），再次是按界面语言显示的「新对话」。打开、关闭、重启后一致，也与 pi 自己的会话选择器（`session.name ?? session.firstMessage`）一致。

- Go：`Transcript.Name` 只含最新 `session_info` 的名称（去首尾空白，空即未命名）；新增 `Transcript.FirstMessage`，按文件顺序在索引前缀内取第一条有文字的用户消息，不看活动分支，截断规则与列表标题相同。列表和转录共用 `firstUserText`，只含空白的消息与纯图片消息一样跳过。`Summary.Title` 在两者都没有时为空。`applyState` 无条件采用 `get_state` 的 `sessionName`。
- 前端：`ChatSession.name` 只存 pi 的显式名称，新增 `firstMessage`。`lib/session-title.ts` 的 `sessionTitle`/`summaryTitle` 是唯一的标题推导；侧边栏、顶栏、通知、命令面板都用它。打开历史会话时先用列表标题占位，转录读到后换成 `firstMessage`；新对话在第一条用户 `message_end` 时按 Go 的 `oneLine` 规则填入。树导航不改名称和 `firstMessage`。
- 命令面板的会话命中是用户内容，`PaletteAction.translate: false` 让它不经 `t()` 显示和匹配。
- 重命名对话框的值只来自显式名称，推导出的标题只作占位提示。

## Alternatives considered

**处处只显示名称或「新对话」。** 列表里所有未命名会话都叫「新对话」，并与 pi 的规则分道，推翻 #51/P-078 的表述。

**扩展清除名称后保留旧名称。** 与文件内容和 pi 的 `getSessionName` 矛盾，列表也得忽略清除记录，推翻 P-078。

**从 `entries` 推导第一条消息。** `entries` 只是活动分支；树导航到另一条根分支后，标题会与列表不同。

## Consequences

- #56 不做：伙伴标记只由 bridge 在新会话启动时写入，pi 在第一条消息前落盘，所以总在 4 MiB 索引前缀之内。`maxIndexBytes` 的注释和架构文档写明这一不变量。
- 若 #50 把会话中途写入的记录（如权限模式）放进会话索引，必须用尾部反向扫描读取（P-078），届时可把伙伴标记并入同一扫描，#56 再议。
- 转录的 `FirstMessage` 与列表一样只在 4 MiB 索引前缀内查找，第一条有文字的用户消息位于前缀之后时两者都为空。
