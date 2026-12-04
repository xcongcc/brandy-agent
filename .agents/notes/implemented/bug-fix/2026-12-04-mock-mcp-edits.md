# Agent Note: 让浏览器预览反映个人 MCP 编辑

Status: implemented

## Problem

[#26](https://github.com/xcongcc/brandy-agent/issues/26) 的 MCP 管理对话框原先从固定夹具读列表。新增、切换和删除直接返回成功，但重读后列表不变。

## Decision

开发预览的 MCP 管理对话框和 Pi 配置摘要共享当前页面内的列表。个人条目跨工作区可读；未信任项目条目只读，同名的个人条目独立编辑。配置确认指纹只随个人 MCP 配置字段变化，不受工作区影响。新增、启停、删除和拒绝请求沿用现有调用签名，不连接 MCP 服务或写磁盘。

## Alternatives considered

**只改表单里的临时列表。** 重开对话框仍读固定夹具，无法验证读写契约。

**模拟完整的项目信任和配置合并。** 验证个人条目不需要另一套信任模型。

## Consequences

重开管理对话框或配置摘要可读回本页编辑；整页重载恢复夹具。API 测试检查拒绝编辑时两处列表不变，Chrome 冒烟测试检查配置摘要能读回管理对话框中的增删和启停。桌面 IPC 不变。

## Related

[会话历史预览改名与删除](2026-12-04-mock-session-history-edits.md) 记录会话夹具的独立契约。
