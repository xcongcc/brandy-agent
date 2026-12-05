# Agent Note: 会话列表前缀扫描复用记录缓冲区

Status: implemented

## Problem

[Issue #234](https://github.com/xcongcc/brandy-agent/issues/234) 的合成会话列表基准中，`ReadBytes` 为每条完整记录分配独立存储。前缀扫描只需在下一次读取之前处理普通记录，无需保留整行副本。

## Decision

`scanPrefix` 使用 `ReadSlice`，普通记录借用读取缓冲区；超过缓冲区的记录独立持有所有片段，仍按完整记录处理。借用的字节不得跨下一次读取保留。读取预算、取消、末尾不完整记录处理及摘要语义不变。[伴侣标记预筛](../bug-fix/2026-12-03-session-list-companion-scan.md)仍负责减少完整解码次数。

## Alternatives considered

**每条记录都复制。** 所有权简单，但普通记录的分配次数随记录数增长。

## Consequences

`TestIndexScanOrdinaryRecordAllocations` 用分配次数而非耗时设限，防止普通记录的逐行分配回归。超长记录仍需要独立存储。[性能记录](../../../../docs-dev/testing.zh.md#性能检查)保留配对测量及摘要正确性证据；分配总量不代表驻留或峰值内存。
