# Agent Note: 主动选择的会话模型成为个人默认模型

Status: implemented

## Problem

[#211](https://github.com/xcongcc/brandy-agent/issues/211) 中，模型选择器只切换当前会话，新会话仍使用旧的默认模型，用户需要重复选择。

## Decision

`chooseModel` 在 pi 的 `set_model` 返回所请求的 provider 和 model ID 后，通过 `SetDefaultModel` 原子更新个人 pi `settings.json` 中的两个默认字段。保留默认思考级别、未知字段和其他会话的状态。保存失败单独提示，当前会话仍保留 pi 返回的模型；返回的模型组合与请求不一致时不保存。

## Alternatives considered

**复用 `SetDefaults`。** 该接口同时修改默认思考级别，而模型选择不是修改思考级别的操作。

**在启动或恢复会话后同步默认模型。** 这会让历史会话的模型、项目覆盖或 pi 的不可用模型回退意外覆盖个人偏好。只有主动选择并得到 pi 确认时才保存。

## Consequences

新会话读取个人默认模型，受信任项目仍可覆盖；已打开的会话不会改变。个人默认值不受历史恢复和不可用模型回退影响。前端测试覆盖确认时机、失败和返回组合不符；配置测试覆盖字段保留及损坏文件保护；真实 pi 集成测试使用临时配置和合成提供商，不发送提示词，覆盖新会话、恢复历史、受信任项目覆盖和模型不可用回退。
