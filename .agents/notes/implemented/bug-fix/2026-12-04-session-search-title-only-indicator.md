# Agent Note: 标明超限会话只匹配标题

Status: implemented

## Problem

命令面板不会搜索超过 2 MiB 的会话正文，但标题命中的结果没有说明这一限制。用户无法区分正文未命中与正文未搜索。

## Decision

搜索复用同次会话列表取得的文件大小。只有标题命中且文件超过 2 MiB 时，结果才带 `titleOnly`，命令面板在该行显示可换行的双语提示。正文命中不带标记；搜索上限、活动分支匹配和取消行为不变。

## Alternatives considered

**提高搜索上限。** 仍会有超限文件，且需单独验证内存和取消，不解决结果缺少说明的问题。

## Consequences

标记不需要额外打开或读取文件。文件大小是同次搜索的列表快照；该行提示不代表未返回会话的正文已被搜索。标题命中按 Enter 仍打开原会话。

## Related

[跳过已知超限会话的正文读取](2026-12-04-skip-oversized-session-search-reads.md) 与标记共用列表记录的大小。
