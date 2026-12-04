# Agent Note: 跟踪 pi 契约夹具的 Windows 专属公告

Status: implemented

## Problem

`GHSA-m6qr-m48x-3xhh` 命中两个 pi 契约夹具锁文件中的 `cross-spawn@7.0.6`，使安全扫描失败。公告适用于 Windows；CI 只在 Linux 安装这两份夹具，brandy 不分发它们。

## Decision

`scripts/audit-allow.txt` 单独记录此公告并关联 [#145](https://github.com/xcongcc/brandy-agent/issues/145)。审计仍扫描三份锁文件并报告该 ID。未记录的其他公告继续阻断，生产依赖和 pi 夹具版本不变。

## Alternatives considered

**覆盖 pi 的依赖或提高最低版本。** 覆盖后协议测试不再代表用户实际安装的 pi。提高最低版本会改变支持范围；只更新 latest 也不会消除最低支持版本夹具中的公告。

## Consequences

登记不修复 Windows 上用户自行安装的 pi。审计按 ID 匹配，并不限制锁文件路径或执行平台。如果根锁文件出现该 ID，或在 Windows 安装夹具，须重新评估，不能以审计通过代替风险检查。两份夹具均不再触发公告后移除这项记录。
