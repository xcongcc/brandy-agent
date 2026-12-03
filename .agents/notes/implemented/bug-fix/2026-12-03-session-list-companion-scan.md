# Agent Note: 减少首次会话列表的伴侣标记解码

Status: implemented

## Problem

[Issue #159](https://github.com/xcongcc/brandy-agent/issues/159) 跟踪首次列出会话的开销。历史文件常含彩色工具输出产生的 `\u001b`。仅凭 `\u` 决定是否解码，会把普通记录整行解码为顶层字段映射。

## Decision

伴侣查找只将含标记字面量、或含可能产生标记字符的真实 Unicode 转义的行交给 JSON 解码器。预筛不识别 JSON 字段范围：正文中的真实转义仍可进入解码。解码器继续按大小写精确匹配顶层字段；最后一条匹配的标记数据无效时，清空伴侣 ID。读取预算、缓存和标题尾扫不变。

## Alternatives considered

**只查找原始字面量。** 会漏掉转义后的标记值。

**增加缓存或索引。** 无法减少首次读取的工作，还会引入失效策略。

## Consequences

`TestListCompanionMarkerDecodeBudget` 从真实 `List` 入口限制完整解码次数；原预筛在同一夹具中尝试 301 次，现有预筛尝试 1 次。测试不设机器耗时阈值。[性能记录](../../../../docs-dev/testing.zh.md#性能检查)给出低转义和彩色工具输出的配对结果。计时只覆盖后端 `List(150)`，不代表侧栏首屏。
