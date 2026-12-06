# Agent Note: 跟踪 pi 契约夹具的 Windows 专属公告

Status: implemented

## Problem

`GHSA-m6qr-m48x-3xhh` 和 `GHSA-w3gc-668g-rf8f` 命中两份 pi 契约夹具锁文件中的 `cross-spawn@7.0.6`。这两则公告适用于 Windows。CI 只在 Linux 安装夹具，brandy 不分发夹具。

## Decision

`scripts/audit-allow.txt` 中，两则公告都关联 [#145](https://github.com/xcongcc/brandy-agent/issues/145)。`GHSA-m6qr-m48x-3xhh` 按编号匹配。`GHSA-w3gc-668g-rf8f` 按公告编号和锁文件路径匹配，两份夹具各有一条登记。最低版本夹具保留 pi 1.6.0 的上游依赖版本，不使用 overrides。

## Alternatives considered

**覆盖 pi 的依赖或提高最低版本。** 覆盖后协议测试不再代表用户实际安装的 pi。提高最低版本会改变支持范围；只更新 latest 也不会消除最低支持版本夹具中的公告。

## Consequences

登记不修复 Windows 上用户自行安装的 pi。根锁文件中的 `GHSA-w3gc-668g-rf8f` 仍阻断审计；`GHSA-m6qr-m48x-3xhh` 的编号登记也适用于根锁文件，因此根锁文件命中该编号时须重新评估。锁文件范围不限制执行平台；如果在 Windows 安装夹具，须重新评估。每份夹具不再触发 `GHSA-w3gc-668g-rf8f` 时，移除该夹具的登记；所有来源都不再触发 `GHSA-m6qr-m48x-3xhh` 时，移除按编号匹配的登记。
