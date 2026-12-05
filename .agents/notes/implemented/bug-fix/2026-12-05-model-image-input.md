# Agent Note: 模型图片输入能力不再在导入时丢失

Status: implemented

## Problem

[#175](https://github.com/xcongcc/brandy-agent/issues/175) 报告：模型支持图片，但会话里显示 `(image omitted: model does not support images)`。pi 判断图片支持只看模型条目的 `input`，缺失时按默认 `["text"]` 处理，并把用户消息里的图片替换成占位符；brandy 不参与这次判断。

brandy 的模型列表导入只解析上下文窗口、输出上限和 reasoning（`internal/piconf/listparams.go`），不读供应商在 `/models` 里声明的图片能力。以报告者的端点为例，列表项包含：

```json
{
  "supports_vision": true,
  "modalities": { "input": ["text", "image"], "output": ["text"] }
}
```

`ListedModel` 没有输入能力字段，`listedToRow` 生成的草稿行不带 `input`，`editModel` 也从不写这个字段；因此“获取模型列表 → 加入 → 保存”之后的 `models.json` 条目没有 `input`，pi 按纯文本模型处理。手动添加的模型同样无法在编辑器里声明图片输入。输入框也不会检查当前模型的 `input`，图片被静默省略。pi 在启动时读取 `models.json`，已经在运行的会话不会自动重新加载。

## Decision

模型列表解析依次读取 `modalities.input` 和 `architecture.input_modalities`（OpenRouter）。值是列表就是最终声明，只保留其中的 `text` 和 `image`，既没有 `text` 也没有 `image` 的列表（包括空列表）也按最终声明处理；两个路径都不是列表时才看 `supports_vision`，`true` 补上 `image`。其他形状忽略，不阻断导入，不按模型名推断。

`ListedModel` 和 `ProviderModel` 增加 `input`。从列表加入草稿时只在声明含 `image` 时写 `["text", "image"]`；纯文本声明不写，因为 pi 的默认值就是 `text`。模型编辑器每个模型增加“图片输入”开关：打开时写 `["text", "image"]`；关闭时移除 `image` 并保证 `text` 在列表里。打开后再关闭、且载入的 `input` 本来不含 `image` 时恢复载入值，所以不会平白写入 `["text"]`。只在用户改动时写，未改动的 `input`（含未知值、空数组）原样保留，无改动的保存不写文件。

输入框在当前模型的 `input` 不含 `image` 且已附加图片时给出明确提示，指向 Pi 配置，不阻止发送。`input` 未知（pi 未返回该字段）时不提示。

`docs-dev/features.md`、`docs-dev/decisions.md`（ADR-028 修订）、`docs-dev/architecture.md`、`docs-dev/ux.md`、`docs-dev/testing.md`、`docs-user/*/guide/models.md`、`docs-user/*/guide/composer.md`、`CHANGELOG.md` 与 i18n 已同步；用户文档说明 pi 在启动时读取 `models.json`，保存后需要新会话。

## Alternatives considered

**按模型名推断图片能力。** 名字和实际能力经常不一致，也无法覆盖中转和自定义端点；这会用一个新的猜测替换一个确定的声明。

**调用供应商或模型探测能力。** 没有通用接口，成本高且结果不稳定；现有列表解析的原则是只采纳供应商声明的值。

**只加编辑器开关。** 导入仍然丢掉已经声明好的 `modalities`，用户必须逐个手动补齐；报告者走的就是导入路径。

**只修导入解析。** 手动添加的模型、旧条目和供应商未声明但实际支持图片的模型仍然无法配置。

## Consequences

报告者的导入路径现在会写出 `input: ["text", "image"]`，pi 不再把图片替换成占位符；手动添加和覆盖的模型也有同一个开关。列表声明与 `supports_vision` 冲突时信任更具体的列表；只有 `text`/`image` 两个值会被写入，供应商字符串不会经 `input` 到达页面。内置模型不在 `models.json` 时仍无法在 brandy 中编辑；供应商未声明且用户不知道模型能力时仍要手动打开。`models.json` 由 pi 在启动时读取，已运行的会话不会自动采用新的 `input`。pi 未返回 `input` 时输入框不提示，可能仍有占位符。

验证：`internal/piconf` 的声明解析、编辑、校验测试覆盖导入、纯文本、空列表/未知值、开关、无改动不写和非法输入；`Composer`、`PiConfiguration` 与 `fetched-params` 的前端测试覆盖提示、开关和预填。`bun run check`、`bun run test:smoke`、`bun run dev:web`（切到纯文本模型、附加图片后看到提示）和 `bun run dev` 的窗口启动均通过；真实 pi 的 `get_state.model.input` 与占位符消失未执行（本机没有可用 pi）。桌面窗口的模型编辑器未能在本会话中用 GUI 自动化打开（缺少系统自动化权限），该面只有 web 预览、冒烟测试与单元测试覆盖。
