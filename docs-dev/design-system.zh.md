# 设计体系

[English](design-system.md) | 简体中文

本页是 brandy 视觉语言的实现参考。[`styles.css`](../frontend/src/styles.css) 是数值的唯一来源；本页说明如何使用和扩展它，避免规范漂移。

先阅读[UX 与视觉方向](ux.zh.md)了解布局与交互意图。

## 分层

1. **原始层**：色板块定义 `--canvas`、`--surface`、`--fg`、`--brand` 等基础值。只有色板可以定义这些值。
2. **语义层**：组件使用 `bg-surface`、`text-subtle`、`border-control`、`bg-brand-soft` 等名称。shadcn 兼容别名（`background`、`foreground`、`primary`、`popover`、`muted`、`destructive` 等）映射到同一组值。
3. **工具层**：字体、圆角、阴影、容器和动效以 Tailwind token 暴露（`text-body`、`rounded-lg`、`shadow-dialog`、`max-w-chat`）。

组件里不要使用裸十六进制、`text-[13px]` 或 `bg-black/30`。缺少数值时新增 token，不要新增任意类。

## 色板

外观由模式（系统、浅色、深色）和色板两个维度组成。每套色板都通过 `light-dark()` 分别适配明暗；模式由 `.dark` 类和 `color-scheme` 控制。

| 色板 | 画布 | 表面 | 品牌 | 品牌文字 |
|---|---|---|---|---|
| 暖砂（默认） | `#f7f6f3` / `#141413` | `#fbfaf8` / `#1b1a18` | `#b45309` / `#e88a4b` | `#94400a` / `#f2a973` |
| 石墨 | `#f6f7f8` / `#101315` | `#fbfcfd` / `#171b1e` | `#2f6fbf` / `#6aa9ef` | `#1b5399` / `#9cc9f7` |
| 潮青 | `#f5f7f6` / `#0f1413` | `#fafcfb` / `#161c1a` | `#0f6f6a` / `#4fb8b0` | `#0a514d` / `#8bd6cf` |
| 纸墨 | `#f7f7f7` / `#111111` | `#fcfcfc` / `#181818` | `#2a2a2a` / `#f0f0f0` | `#1a1a1a` / `#ffffff` |

规则：

- 主操作使用 `primary`（浅色近黑，深色近白），不使用品牌色。
- 品牌色表示身份、活动状态和焦点环。`brand-ink` 是可用于文字的品牌色。
- 成功、警告、危险色在各色板之间共用。
- 终端在所有色板中保持深色，由 `--term-bg`、`--term-fg`、`--term-selection` 控制。

### 新增或修改色板

1. 在 `styles.css` 中新增 `[data-palette="id"]` 块，包含全部 token：canvas、surface 1–3、fg、subtle、faint、border、border-strong、control、brand、brand-ink、brand-soft、brand-fg、success、warning、danger。
2. 校验对比度：正文和 11–12 px 标签 4.5:1；图标和控件边界 3:1。明暗两种模式都要检查。
3. 把 id 加入 `internal/settings/settings.go` 的 `settings.Palette` 和 `Valid()`，以及 `frontend/src/lib/types.ts` 的 `PALETTES`/`Palette`。不要改 `frontend/src/mygo.ts`，它是生成文件，色板 id 保持 `string`。
4. 在 `frontend/src/lib/i18n.ts` 增加中文名，并更新 mock 设置。
5. 在 `components/settings/AppearanceSection.tsx` 的 `PALETTES` 中增加预览项；卡片通过 `data-palette` 渲染该色板自己的 token。
6. 运行 `bun run check:web`、`go test ./internal/settings/`；schema 变化时补迁移测试。

## 字体

| Token | 字号 | 行高 | 用途 |
|---|---|---|---|
| `text-nano` | 10 px | 1.4 | 仅用于紧凑的上下文百分比徽标 |
| `text-micro` | 11 px | 1.45 | 大写标签、元数据、计数、键帽 |
| `text-label` | 12 px | 1.45 | 按钮、表单标签、紧凑列表 |
| `text-body` | 13.5 px | 1.7 | Markdown、输入框、会话正文 |
| `text-body-lg` | 14 px | 1.6 | 对话框标题、消息容器 |
| `text-title` | 16 px | 1.35 | 页面或卡片标题 |
| `text-heading` | 20 px | 1.25 | 区块标题 |
| `text-display` | 30 px | 1.15 | 空状态主标题 |

桌面端正文有意低于网页 16 px 基线。不要再缩小：10 px 是下限，且只用于紧凑的上下文百分比徽标；其他标签使用 11 px 或更大，并仍需 4.5:1 对比度。代码字号使用 `--code-font-size`，由设置中的代码字号控制。Markdown 表格使用 `text-label`。

`cn` 从 `frontend/src/lib/cn-tables.ts` 识别这些自定义字号；修改 `--text-*` token 后运行 `bun run cn:build`，字号与文字颜色类才能继续正确合并。

## 间距、圆角、阴影、动效

- 间距遵循 Tailwind 的 4 px 体系。常用节奏：2、6、8、12、16、24。
- 圆角：`xs` 4、`sm` 6、`md` 8、`lg` 10、`xl` 12、`2xl` 16。控件用 `md`；卡片和对话框用 `lg`/`xl`。
- 阴影只有 `shadow-popover`、`shadow-dialog`、`shadow-float`。浮层从中选择，不用其他阴影。
- 只有一个遮罩 `--scrim`，由 `DialogOverlay` 和窄窗浮层使用。
- 动效：快速 120 ms、基础 160 ms、慢速 200 ms，ease-out。遵守 `prefers-reduced-motion`。除流式光标和 `pulse-soft` 状态点外，不做持续动画。

## 组件

| 组件 | 位置 | 说明 |
|---|---|---|
| `Button` | `components/ui/button.tsx` | 变体：primary、secondary、outline、ghost、brand、destructive、quiet。尺寸：xs、sm、md、lg、icon、icon-xs、icon-sm、icon-lg。 |
| `DialogSurface` / `DialogHeader` | `components/ui/dialog-shell.tsx` | 宽度 440、600、720、900。共用边框、标题栏、关闭按钮、正文和底部节奏。 |
| `DialogOverlay` | `components/ui/dialog-shell.tsx` | 唯一的遮罩实现。 |
| `Field`、`TextInput`、`Textarea` | `components/ui/field.tsx` | 通过 `htmlFor` 关联标签，控件边界 3:1，品牌色焦点。`StackedField`（标签文字在控件上方）和 `InlineField`（标签文字在控件前）把控件包进一个 `<label>`，用于紧凑的设置表单；`components/settings/` 和 `components/pi-config/` 中的每个控件都由它们或 `CheckboxField` 标注，不用原生 `<label>`。对话框里的文本输入一律用它们；密集对话框传 `text-label`。对话框或面板标题栏中的搜索行传 `border-0 bg-transparent px-1.5 focus-visible:-outline-offset-2`：保留全局焦点框并画在行内，不会被对话框边缘裁掉。`dialog-inputs.test.ts` 解析所有组件，在 `field.tsx` 和聊天输入框之外拒绝原生的文本类 `<input>` 和 `<textarea>`；file、hidden、range 类型不受限。 |
| `Select` | `components/ui/select.tsx` | Base UI 单选下拉。不要使用原生 `<select>`。 |
| `Combobox` | `components/ui/combobox.tsx` | Base UI 可搜索单选下拉。弹窗支持侧栏。 |
| `Autocomplete` | `components/ui/autocomplete.tsx` | Base UI 带建议列表的自由文本输入框（自由文本组合框）；值可以是任意字符串。与 `Combobox` 共用输入框和弹窗样式。 |
| `Checkbox` | `components/ui/checkbox.tsx` | Base UI 复选框。不要使用原生 `type="checkbox"`。 |
| `Tooltip` | `components/ui/tooltip.tsx` | Base UI 工具提示，共用延迟和弹窗表面。不要使用原生 `title=`。 |
| `Popover` | `components/ui/popover.tsx` | Base UI 浮层，用于可交互面板；从触发器定位，共用弹窗表面。 |
| `SectionLabel` | `components/ui/section-label.tsx` | 11 px 大写分组标签。 |
| `Kbd` | `components/ui/kbd.tsx` | 统一边框和尺寸的键帽。 |
| `StatusPill` | `components/ui/status-pill.tsx` | 色调：neutral、ready、brand、success、warning、danger、faint。 |
| `Message`、`Bubble`、`Marker`、`Trace` | `components/ui/` | 会话记录原语。 |
| `Toast` | `components/ui/toast.tsx` | 使用 popover 表面和 popover 阴影。 |

不要使用原生浏览器 UI：`title=` 工具提示、原生 `<select>`、原生复选框、`<datalist>` 建议列表，或 `window.confirm`/`alert`/`prompt`。改用 `components/ui/` 中的 Base UI 封装。`dialog-inputs.test.ts` 检查这些规则。原生 `<select>`、`<option>`、复选框、单选框和 `<datalist>` 按标签名匹配。`title` 和对话框调用借助 TypeScript 类型检查器：React 传给 HTML 元素的 `title`（直接写在元素上，或经 Button、TooltipTrigger 等原语传入）会失败，组件自己的 `title` 属性（如 FormSection 的标题）不受影响；解析为浏览器 `alert`、`confirm` 或 `prompt` 的调用会失败。

工具卡、diff、审批坞、扩展状态栏、更改面板和输入框等产品专用表面使用同一套 token，但保留自己的布局。

## 无障碍规则

- 正文和标签在实际背景上达到 4.5:1，包括带色调的状态胶囊和活动行。
- 大字、图标和控件边界达到 3:1。
- 不只用颜色表达状态；圆点和底色必须配文字。
- 每个控件都有可访问名称。输入框使用 `htmlFor` 或 `aria-label`。占位符写示例值，不代替标签。搜索框可以把提示语同时用作标签和占位符。
- 单选按钮暴露 `aria-pressed`。标记当前项的列表用 `aria-current`，可切换的面板用标签（`ui/tabs.tsx`）。
- 全局焦点：2 px `--focus-ring` 外框，偏移 2 px。不要移除。
- 可聚焦控件不加 `outline-none` 或 `outline-hidden`。在 Tailwind v4 中它们会设置 `outline-style: none`，`focus-visible:outline-2` 无法恢复（[P-075](pitfalls.zh.md)）。只有以其他方式显示焦点的元素才使用它们：以 `data-highlighted` 高亮的弹出项，或由边框、容器显示焦点的输入框。文本控件和下拉选择的触发按钮用 `focus-visible:outline-offset-1` 收紧偏移。
- 组件不用 `focus-visible:ring-*` 或半透明的 `focus:`/`focus-within:` 阴影（如 `focus-within:ring-ring/50`）自绘焦点指示；容器内的控件获得焦点时，由该控件的焦点框表示。50% 透明度的 `ring-ring/50` 在八种色板与明暗组合中有七种对画布和表面只有 2.0–3.0:1，低于 3:1 下限；全局焦点框在所有组合下都在 4.3:1 以上。`focus-ring.test.ts` 拒绝去除外框（包括 `[button,a]:` 这类变体前缀之后的去除）并加上 `focus-visible:outline-*` 或 `focus-visible:ring-*` 的类名字符串，以及任何带透明度（`ring-*/NN`）的 `focus:`、`focus-within:`、`focus-visible:` 阴影。
- 通知视口（`components/ui/toast.tsx`，`tabIndex=-1`）保留 `outline-none`。F6 只是经过它把焦点带到通知：通知堆叠随之展开，再按 Tab 进入某条通知，通知显示全局焦点框。给这条固定定位的空白区域画框没有意义。
- 控件，或工具提示里有自身未显示信息的元素（「已自动授权」标记、扩展状态），才进入 Tab 顺序。装饰性或已完整显示的文字不进入。
- 优先使用带文字的控件；纯图标按钮必须有 `aria-label` 和共享工具提示。

## 响应式行为

- 面板是否停靠取决于 App 根元素缩放后的 CSS px 宽度和面板宽度，通过 `data-layout-stage` 暴露（`lib/panel-layout.ts`、`lib/panel-widths.ts`）。根元素不宽于侧栏宽度 + 620 px（默认 900 px）时，侧栏变为带遮罩的浮层，选择项目、会话或设置后自动关闭。不宽于两个面板宽度之和 + 460 px（默认 1100 px）时，右侧面板变为带遮罩的 sheet，但用户主动关闭侧边栏、根元素仍宽于侧栏的切换点且宽于右侧面板宽度 + 460 px 时除外：实际布局级别为 0，右侧面板停靠。侧边栏状态转换仍依据测量所得的级别。两个浮层都相对 App 根元素定位，宽度用 `%` 而不是 `vw`。
- 对话框宽度使用 `calc(100% - 48px)`，任何界面缩放下都不会超出窗口。
- 间距（gap）使用 `styles.css` 中的 `--gap-*` 档位，单位为 CSS px，沿用 4 px 刻度；Tailwind 的 `gap-*`、`gap-x-*` 和 `gap-y-*` 先读取这些档位，找不到时才回退到基于 rem 的 `--spacing`。WKWebView 会缩放以 rem 表示的宽度、内边距和外边距，但不缩放 rem 间距，因此两个控件之间的 rem 间距始终是 6 或 8 屏幕 px，而控件本身从 22 px 放大到 44 px（[P-076](pitfalls.zh.md)，#41）。使用新的间距工具类前先在这里添加档位，也不要用 rem 写间距；`use-width-stage.test.ts` 中的测试会拒绝这两种情况。
- 缩放界面内与尺寸相关的布局，通过 `useWidthStage`（`lib/use-width-stage.ts`）读取元素自身的 `clientWidth`：面板停靠、顶栏、输入框工具栏，以及起始卡片和 pi 配置表单的网格。界面字号会缩放页面；媒体查询不考虑这一缩放，WebKit 的容器查询按未缩放的宽度计算（[P-076](pitfalls.zh.md)）。不要使用视口断点、Tailwind 的响应式或容器变体，或带宽度条件的 `matchMedia`；`use-width-stage.test.ts` 中的测试会拒绝它们。`pointer-fine:` 和 `prefers-*` 查询描述的是设备而不是尺寸，可以使用。
- 依赖窗口的高度读取元素的 `clientHeight`，不使用视口单位。会话记录滚动区把可见高度发布为 `--transcript-height`（`lib/transcript-viewport.ts`，只在变化时写入，界面字号变化时重新测量）；展开的工具输出以 `max(12rem, 它的 70%)` 为上限。同一个测试拒绝视口单位（`vh`、`vw`、`dvh` 等）和 Tailwind 的 `h-screen`/`*-dvh` 尺寸。

## 验证

- `bun run check:web`：格式、lint、类型检查。
- `go test ./internal/settings/ ./internal/app/`：色板持久化与迁移。
- 视觉检查：每套色板的明暗模式、11 px 标签、焦点环、窄窗浮层。见[测试](testing.zh.md)。

## 相关

- [UX 与视觉方向](ux.zh.md)
- [功能实现](features.zh.md)
- [测试](testing.zh.md)
