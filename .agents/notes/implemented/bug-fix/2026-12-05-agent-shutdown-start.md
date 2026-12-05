# Agent Note: 关闭应用后拒绝启动 pi 会话

Status: implemented

## Problem

`Start` 可能仍在等待 pi 路径解析，此时 `Shutdown` 已移除所有已登记的会话。
如果解析返回后仍允许启动，新进程不在关闭流程的清理范围内。

## Decision

`Shutdown` 在 `m.mu` 下先把 manager 标记为退出，再移除已登记的会话。
`Start` 在创建子进程并登记会话的同一临界区检查该标志。

## Alternatives considered

**只在解析前检查。** 解析会在锁外等待；应用可能在检查通过后、创建子进程前关闭。

## Consequences

关闭先取得锁时，迟到的 `Start` 不会创建子进程，也不会登记会话。
启动先取得锁时，关闭流程会清理已登记的进程。
解析和进程清理都不持有 `m.mu`，关闭无需等待尚未完成的解析。
