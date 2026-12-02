# Agent Note: 通过 shadcn 更新修复 minimatch 审计

Status: implemented

## Problem

开发依赖 `shadcn` 经 `ts-morph` 和 `@ts-morph/common` 引入 `minimatch` 10.x。安全门禁会扫描开发依赖，并阻止带有公告 `GHSA-g3hv-75wg-m249` 和 `GHSA-c859-jr93-m5j4` 的更新进入主分支。

## Decision

将 `shadcn` 从 4.23.0 升到 4.23.1。这个补丁版本上调了 `ts-morph`，新依赖链要求 `minimatch` 11.x；锁文件解析到的 11.0.10 不在上述两个公告的受影响范围内（`GHSA-c859-jr93-m5j4` 影响 11.0.7 及以下，依赖范围 `^11.0.1` 本身仍允许这些版本）。使用 CI 固定的 Bun 重新生成锁文件。发布许可清单仍核对准确版本；上游两版所附的 MIT 许可证和实际打包的 CSS 逐字节相同，许可清单只更新对应版本和审阅摘要，生成的完整报告只变更 shadcn 的版本标题。不手工改锁文件，不改 `audit` 门禁或豁免名单。

## Alternatives considered

**直接覆盖 `minimatch` 版本。** 旧父包未声明兼容 11.x。上游补丁已更新依赖范围，不需要本仓维护覆盖规则。

**只忽略公告。** 审计确定发现了受影响的依赖，而现有补丁可以消除告警，无需例外。

## Consequences

修复改变开发工具的传递依赖，不升级 Streamdown 或 Go 依赖。依赖 PR 更新基线后仍须通过其自己的 `audit`；安全扫描显示这两个公告消失不代替对其他公告的验证。
