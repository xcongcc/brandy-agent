# Agent Note: Mermaid 全屏 SVG 宽度

Status: implemented

## Problem

[#204](https://github.com/xcongcc/brandy-agent/issues/204)：macOS WKWebView 中行内 Mermaid 图正常，全屏操作按钮也正常，但图表空白。Streamdown 2.8.1 的全屏 SVG 带 `width="100%"` 属性和图表固有 `max-width`，上游 CSS 将其宽度设为 `auto`。系统 WKWebView 将该 SVG 的宽高解析为 0，而父容器尺寸正常；Chrome 无此现象。

## Decision

只在 Mermaid 全屏 Portal 内恢复图表根 SVG 的 `width: 100%`，保留原有最大宽度、自动高度与缩放逻辑。行内图及控制按钮的 SVG 不受影响。

## Alternatives considered

**根据 viewBox 写入像素宽高。** 能恢复图表，但需要干预渲染器或修改 DOM 属性；恢复百分比宽度已经解决零尺寸问题。

## Consequences

修复依赖 Streamdown 全屏图表的 DOM 结构与 Mermaid 的固有最大宽度。升级 Streamdown 时复核原生全屏、缩放、重置和退出；Chrome 冒烟测试不能单独证明 WebKit 的尺寸行为。
