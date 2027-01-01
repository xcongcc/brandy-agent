# 决策

[English](decisions.md) | 简体中文

状态：**2026-11-22 已接受**，依据第一轮 grilling 问答（全部选 A）。
Q6 扩展冲突约束适用于 ADR-008、ADR-009 和 ADR-010。

格式为轻量 ADR：背景、决策、后果、替代方案。

---

## ADR-001 — 通过 RPC 与 pi 通信，不用 SDK

**背景。** 我们需要真正的扩展/包/技能兼容性和进程隔离。SDK 只有 TypeScript，且需要重新实现 pi 的资源加载器、认证和扩展 UI bridge。RPC 有文档，在 pi 1.x 内稳定。

**决策。** 每个打开的会话启动 `pi --mode rpc`。通过 stdin/stdout 通信严格 JSONL。按 ID 关联命令。stderr 只作诊断。

**后果。** pi 按原有规则从 brandy 档案加载扩展，不使用终端 pi 档案。pi 崩溃不会杀死应用。RPC 的 UI 子集是硬限制；我们把它暴露出来。我们依赖已安装的兼容 pi。

**替代方案。** 在随附的 Node 进程中用 SDK（pi-agent-desktop、ThinkRail）；因版本耦合、进程重量和扩展 UI 重复而否决。重新实现 pi（直接否决）。

---

## ADR-002 — 用 mygo webview 外壳，不用原生 UI

**背景。** 产品需要 Markdown、语法高亮、diff、虚拟化转录、可访问对话框和快速 UI 迭代。mygo 可用约 10 MB 的二进制在系统 webview 中承载 Web 前端，也可用 Go 绘制原生 UI。

**决策。** 使用 mygo 的 webview 窗口，配 Vite/React 前端。使用隐藏的内嵌标题栏和原生菜单。对话框、菜单、通知、shell 集成和窗口装饰使用 mygo 的原生 API。

**后果。** 外壳小，不打包浏览器，可用 Web 生态。总占用包含 WKWebView 辅助进程。必须净化所有渲染的 Markdown，绝不在受信页面加载第三方 HTML。

**替代方案。** mygo 原生 UI（定制 UI 工作太多；没有 Web 生态）；Electron（太重）；Tauri（不是要求的框架）。

---

## ADR-003 — 每个打开的会话一个 pi 进程，保持存活

**背景。** 用户期待并行聊天和后台工作。pi 会话恢复便宜，冷启动昂贵（带许多扩展时 1.5 秒）。

**决策。** 每个打开的会话启动一个 pi 进程。应用运行期间保持存活。切换聊天从不停止运行。"Sleep" 操作停止一个；关闭应用停止全部。默认最多同时存在 6 个活动会话，并给出明确警告。

**后果。** 内存随打开的会话增长（pi 是重的那部分）。后台完成和审批可用。必须谨慎处理进程退出和恢复。

**替代方案。** 单个活动进程（失去后台工作）；每个工作区一个进程（pi 的一个 RPC 进程没有多会话运行时）。

---

## ADR-004 — 启动前由应用管理项目信任

**背景。** RPC 模式下 pi 的信任上下文是 `hasUI: false`；项目本地扩展/设置不加载，也不出现提示。已复现。

**决策。** 应用读取 `~/.brandy-agent/agent/trust.json`，并检测需要信任的资源。未决定且存在资源时，显示原生/Web 信任对话框，列出将加载的内容。持久化应用的决定。仅在受信时传 `--approve`；否则不传。永不写 pi 的 `trust.json`。项目的需信任资源变化时重新提示。

由会话管理器而非渲染进程决定 `--approve`：`Agent.Start` 读取规范工作目录的已保存决定。信任决定会保存需信任资源的指纹（名称、文件路径、大小、最多 8 MiB 的内容，之后为大小和修改时间，以及符号链接目标；链接到的目录也会遍历，每个真实目录一次，最多 20,000 个条目）。任何差异，包括删除或编辑文件，都会让项目回到未决定状态，对话框列出当前内容。指纹出现之前保存的信任决定，以及 brandy 首次见到的 pi `trust.json` 批准，会以当前指纹沿用，不弹窗；之后的变化重新提示。显式拒绝在资源变化后仍保持拒绝。brandy 自己编辑项目的 `.pi/mcp.json` 时，仅当编辑前指纹仍一致才刷新指纹。

**后果。** 终端 pi 的信任记录不适用于 brandy。brandy 的信任决定不会写回 pi 的存储。信任变化后应用必须重启会话。pi 批准一旦被沿用就成为 brandy 的决定，之后修改 pi 的记录不再影响它。对已信任资源的任何编辑（包括用户自己的编辑）都会重新询问。超过 8 MiB 读取上限的内容只比较大小和修改时间，超过 20,000 个条目遍历上限的部分不做比较。

同一个决定也控制 Git，见 ADR-021。

---

## ADR-005 — pi 拥有数据；应用拥有 UI 状态

**当前范围。** 个人数据不再与终端 pi 共享。写入边界以 ADR-020 为准。见[档案与数据所有权](architecture.zh.md#档案与数据所有权)。

**原背景。** pi 会话 JSONL、认证、模型、设置和包原先与 CLI 共享。背着 pi 写入有损坏和不兼容风险。

**原决策。** 永不写 pi 会话 JSONL、`auth.json`、`models.json` 或 `settings.json`。变更使用 pi 命令（prompt、fork、rename、compact、install、auth）。会话 JSONL 只读作显示缓存。应用状态存在于 `PathUserData`（最近工作区、信任决定、UI 偏好、权限）。

**后果。** 应用与 pi 的会话格式保持兼容。部分操作需要重启会话。关闭进程后通过回收站删除会话。

**替代方案。** 直接编辑 JSONL（脆弱，破坏分支/压缩不变量）；直接写认证（安全和格式风险）。

---

## ADR-006 — 从 JSONL 快速出转录，pi 为准

**背景。** 243 条消息的会话调用 `get_messages` 返回 566 KB，耗时约 1.5 秒，含 pi 启动。首次绘制等它会显得慢。

**决策。** 打开时，用 Go 读取会话文件的活动分支，立即发送显示转录。并行启动 pi。实时事件更新显示。`get_messages`/`get_state` 校正模型、用量和任何差异。显示缓存永不用于模型上下文。

**后果。** 典型会话的转录绘制低于 150 毫秒。必须实现感知分支/压缩的显示解析，并容忍 pi 启动时的部分数据。差异由 pi 的权威消息纠正。

**替代方案。** 等待 `get_messages`（简单，慢）；仅按需解析（首次滚动慢）。

---

## ADR-007 — 仅增量流式传输，16 毫秒合并

**背景。** 按 token 发送累积的助手快照，字节和 CPU 都是 O(n²)（PI-Desktop ADR 0242）。token 速率可能超过显示帧率。

**决策。** 在 Go 中按消息和内容块合并 `message_update` 的文本、思考和工具调用参数增量，每 16 毫秒的 tick 刷新一次，并在任何会话的任何其他事件（工具事件、消息结束、中止、错误、状态和扩展 UI）前立即刷新，因此其他事件会提高增量事件的频率。合并后的工具调用增量保持 pi 的 `message_update` 形状（#23）。只发送增量加权威 `message_end`。UI 追加到实时消息，结束时替换。

**后果。** 线上成本线性，渲染平滑，顺序保留。前端必须处理重置/替换事件（提供方重试/编辑）。

**替代方案。** 在渲染器合并（太晚；序列化已发生）；发送完整快照（否决）。

---

## ADR-008 — 随附 bridge 扩展，带命名空间并由 CLI 加载

**背景。** RPC 缺少树导航、计划模式开关和做审批决定的地方。把我们的逻辑作为项目扩展加载需要信任，还会污染用户的包列表。

**决策。** 交付一个小型 `brandy-agent-bridge` pi 扩展，嵌入应用二进制，版本变化时写入应用数据，每个 pi 进程用 `-e` 加载。它注册带命名空间的命令（`brandy-agent-navigate`、`brandy-agent-plan`），监听 `tool_call` 做审批，通过 `setStatus` 发布用量/状态。永不写 pi 数据。项目信任仍归应用。

**后果。** 填补 RPC 缺口，无需全局安装。bridge 必须在支持的版本范围内跟踪 pi 的扩展 API，功能缺失时优雅降级。

**冲突规则（Q6）。** 命令带 `brandy-agent-*` 命名空间；bridge 永不注册 `todo`、`ask_user_question`、`plan` 或 `subagents` 工具/命令。不得删除或重写用户包。检测到现有 plan 命令时，应用将其暴露出来，而不是声称拥有它。

**替代方案。** 安装全局包（可见/持久，难以随应用版本化）；fork pi（无法维护）。

---

## ADR-009 — 计划模式作为一等应用模式

**背景。** Claude Code/Codex 用户期待计划优先的工作流。pi 设计上省略计划模式；扩展存在，但不是人人都装。

**决策。** 编辑框开关进入计划模式。bridge 扩展把活动工具集切换为只读内置工具（以及已知的只读扩展工具），通过 `before_agent_start` 注入计划指令，阻止变更工具。模型在聊天中写计划。"Approve plan" 退出计划模式并发送执行指令。模式持久化在自定义会话条目中，并反映到 UI。

**批准流程（#35）。** 由 bridge 判定哪条回复是计划：分支上最后一条消息是带文本、正常结束的助手回复，它之前最近的 `brandy-agent-plan` 条目为 `{plan:true}`，它之后既没有计划条目也没有 `brandy-agent-plan-execute` 消息（其他扩展的自定义消息不算），且计划模式开启。bridge 在 `agent_end`、`session_start`、`session_tree` 和计划命令时把该条目 id 发布为状态 `brandy-agent:plan-candidate`，运行开始时清除。页面在会话空闲时根据这个状态显示批准卡片。`/brandy-agent-plan approve <entryId>` 复用同一判定：计划模式已关闭时不做任何事（重复请求）；id 不是当前计划时只发出警告；否则关闭计划模式（`{plan:false}`），并以 `brandy-agent-plan-execute` 自定义消息（`details.planEntryId`，`triggerTurn: true`）调用 `pi.sendMessage`。这条消息在会话中记录批准，并在同一会话中开始执行，计划、已探索的上下文和缓存都得以保留。权限模式不变，对这次运行与其他运行一样生效。pi 在后台保存消息并开始运行，失败由 pi 自己报告，所以不做回滚：模型或登录错误显示为回复，批准记录保留；pi 准备运行时失败（压缩或 `before_agent_start` 处理器）则计划模式已关闭、不保存消息、也不运行。`session_start` 恢复计划模式时不再追加条目，打开会话不会写入文件，也不会隐藏其中的计划。

**计划审阅（#303）。** 卡片上的「编辑计划…」打开一个对话框，包含计划回复的原文、备注输入框和会话的模型列表。计划回复本身永不修改（ADR-005）：修改后的计划和备注通过 `/brandy-agent-plan approve <entryId> <JSON>`（`{plan?, notes?}`，只发送有变化的字段）传递，bridge 把它们追加到 execute 消息的模型输入中（"按这份修改后的计划执行，而不是上面的计划"），并保存在消息的 `details` 里，会话记录在批准标记下方显示。bridge 先做同样的候选检查，JSON 无法读取或含有 `plan` 和 `notes` 以外的键时不批准任何内容，因此字段改名不会悄悄丢掉用户的修改。没有任何修改时，命令和消息与普通批准完全相同。选择了与当前不同的模型时，先经 `set_model` 切换，做法与模型选择器完全相同（作用于此对话，并保存为个人默认模型）；pi 拒绝或报告了另一个模型时，不发送批准命令。随后的批准若只得到警告（计划已变化），已切换的模型不会切回。采用对话框而不是展开卡片：对话坞不遮挡会话记录，长计划需要 900 px 宽、正文滚动而底栏固定的对话框；这沿用了「带关注点压缩…」的先例，即一步完成的操作旁边配一个用于变体的对话框。草稿保存在应用中，以对话和计划条目为键，因此对同一份计划按 Esc 不会丢失。卡片上的「批准并开始」仍是一键路径，两处都没有批准快捷键。没有在 bridge 内切换模型（`pi.setModel`）：页面现有的 `set_model` 路径已经会报告错误、刷新会话模型并保存默认模型。

**后果。** 安全探索和显式批准。Bash 仍强大；计划模式下变更类 bash 命令被拒绝/询问。计划模式不是安全边界；批准和操作系统才是边界。

**冲突规则（Q6）。** 我们的命令是 `brandy-agent-plan`，不是 `plan`。如果 `get_commands` 显示已安装的计划模式命令，UI 提供它，而不是假装我们的开关控制它。我们永不禁用其他扩展。

**替代方案。** 无计划模式（能力差距）；单独的规划 agent/模型（重，违背 pi 的单会话模型）。

---

## ADR-010 — 智能审批，可选且感知扩展

**背景。** pi 没有内置权限。用户可能已运行防护扩展（这台机器有 `cc-safety-net`）。问两次体验差；从不问不安全。

**决策。** 每个会话有一个权限模式：默认权限（`smart`）、自动授权（`auto`，被标记的调用可由 AI 判断放行；ADR-026）或完全权限（`allow`，不显示内置审批）。设置只保存新会话的初始模式；会话把自己的模式保存在会话文件中，重启、分叉和克隆后保持不变（#50）。已删除「全部询问」，保存的 `ask` 按 `smart` 读取。「使用 brandy 审批」和防护检测构成单独的开关（`on`/`off`），在进程启动时确定；完全权限是模式，不是开关。修改「使用 brandy 审批」只对之后启动的会话生效，不推送给运行中的会话（#24）。权限模式只在启用审批时启动的会话中生效；要为已打开的会话启用审批，需关闭后重新打开。每次把会话切换到完全权限、或把完全权限设为默认值时，都需要确认。Smart 自动允许工作区内的编辑/写入，以及路径或 `grep` glob 不指向敏感文件或凭据目录的只读工具；对破坏性/工作区外/特权 bash、工作区外的编辑/写入、敏感路径和未知风险工具进行询问。工作区外的读取不询问，因为 pi 从那里加载技能和文档。请求保持待定直到回答（不自动拒绝；自动授权的判断只会放行或询问）。授权可以一次或整个会话；某条完全相同的项目内包命令，还可以在受信任的项目中始终允许（ADR-043）。检测已知防护扩展，并提供为该配置禁用我们的防护。策略由 pi 内的 `brandy-agent-bridge` 执行，不由渲染器执行。

**后果。** 有用安全，无需持续提示。启发式不是沙箱；必须明确记录。用户可以选择退出。不得对现有防护配置重复提示。

**冲突规则（Q6）。** 档案 `settings.json` 的 `packages` 列出已知防护包时才检测到它，按 pi 的包身份匹配（npm 按不带版本的包名；Git URL 和本地路径按最后一段；排除写了 `extensions: []` 的条目）。已安装但未列出的包和名称相近的包不算。会话中列出的防护是否生效无法观察，所以检测基于配置。存在时，该工作区的应用防护默认关闭，UI 说明哪个防护处于活动状态。启用我们的防护是显式的。我们的 bridge 不阻止其他防护已阻止的调用，也不为同一工具调用重复提示。

**替代方案。** pi 原生自主（无提示）；全部询问（吵）；仅操作系统沙箱（v1 超出范围）。

---

## ADR-011 — 前端技术栈

**背景。** 我们需要精致、可访问、高性能的 UI，代码库规模适合小团队。

**决策。** React 19 + TypeScript + Vite。Tailwind CSS v4 配设计 token。**Base UI** 原语，用生成的 shadcn 风格组件样式化；AI Elements 的消息/trace/附件/标记组件适配到 Base UI。Zustand 管理会话/UI 状态。`@tanstack/react-virtual` 用于转录，支持动态行测量和固定末端滚动模型。**Streamdown** 渲染 Markdown，配官方 code（Shiki）、KaTeX 数学、CJK 和 Mermaid 插件。`diff` 解析 patch。Lucide 图标。

**后果。** 迭代快，原语可访问，生态好。Markdown 渲染器是懒加载块（1.75 MB，gzip 580 KB），主块 634 KB（gzip 198 KB）。生产构建省略 source map。转录按行 memo 并虚拟化；流式 Markdown 每帧最多渲染一次，增量只让转录区渲染（ADR-036）。

**替代方案。** Radix 加第二套原语层（否决：两套设计系统）；手写 Markdown（否决：表格/数学/图表/代码维护）；Svelte/Solid（运行时更小，生态更小）；原生 UI（否决）；Electron 渲染器惯例（不适用）。

---

## ADR-012 — 本地优先持久化，用 JSON 不用 SQLite

**当前范围。** 应用设置已移到 `~/.brandy-agent/settings.json`。JSON 持久化方式不变。无法解析的文件先复制为 `settings.json.corrupt-<时间>` 再写入默认值，无法读取的文件阻止写入（ADR-023、P-077）。见[档案与数据所有权](architecture.zh.md#档案与数据所有权)。

**背景。** 应用状态很小：最近工作区、信任决定、UI 偏好、权限策略、窗口布局。会话历史属于 pi。

**原决策。** 应用状态存为 `PathUserData` 下的带版本 JSON 文件，原子写入加文件锁。按文件 mtime/大小缓存会话索引元数据。v1 不依赖数据库。

**后果。** 易检查和备份；不需要迁移框架。这个规模重写整个文件没问题。损坏文件回退到默认值并报告，永不静默覆盖。

**替代方案。** SQLite（为少许收益增加依赖）；pi 的设置（混合应用和 agent 配置）。

---

## ADR-013 — 性能预算是验收标准

**背景。** "性能优秀"作为形容词不可测试。

**决策。** 预算：

| 指标 | 预算 |
|---|---|
| 窗口可见（热启动） | < 700 ms |
| 1k 条消息会话的首次转录绘制 | < 150 ms |
| 流式 UI 帧成本 | 典型 < 8 ms，不重渲染整个转录 |
| 空闲应用占用（不含 pi） | < 120 MB 物理内存 |
| 空闲 CPU | ~0% |
| 应用包（不含 pi） | < 30 MB |
| 会话切换（有缓存） | < 100 ms |
| 会话列表标题扫描，64 MB 且尾部无重命名的文件（热缓存） | < 50 ms |
| 第一页历史（热缓存）：这一页加上最近一次压缩和待办列表之后的字节；没有待办列表的会话要走到根（ADR-031） | < 150 ms |

在交付机器上测量。回归记录在 `testing.zh.md`。

**后果。** 驱动架构（快速 JSONL、增量合并、虚拟化）。先测量再声称。

**替代方案。** "尽力而为"（否决；不可验证）。

---

## ADR-014 — macOS 优先，跨平台代码

**背景。** 交付机器是 macOS arm64。mygo 支持 macOS、Windows、Linux。三平台完整 QA 不在第一版范围内。

**决策。** 发布并验证 macOS arm64。所有平台特定代码放在小辅助函数后（路径、登录 shell、打开/显示、回收站）。在可行时保持 Windows/Linux 构建可编译，记录为未测试。前端除修饰键外不做 macOS 专属假设。

**后果。** 可信的第一版，不假装做过跨平台 QA。Windows/Linux 后续做加固。

---

## ADR-015 — 英文与中文 UI，默认跟随操作系统

**背景。** 产品开源，目标不止一个用户；需求方写中文。Claude Code/Codex 以英文优先。

**决策。** 提供英文和中文语言（`zh`）。新档案跟随操作系统：操作系统语言列表中第一个 brandy 支持的语言决定结果；中文（任何书写体系或地区）对应 `zh`，其余为英文。设置中可选「跟随系统」、English 和中文；明确的选择优先。已有档案保留「跟随系统」出现之前显示的语言。主外壳/对话框字符串放在 `lib/i18n.ts`，以英文源文本为键，用 `t()` 查找和 `{name}` 占位符。根组件订阅语言变化，避免非 React memoization 冻结文案。原生外壳/更新器语言通过 `mygo.App.SetLanguages("en", "zh-Hans")` 和 `mygo.App.SetLocale` 跟随同一个解析结果。应用显示名为 `brandy`。构建标识独立于显示文案；包名、应用标识和版本来源见[构建与发布](release.zh.md)。

**后果。** 中文用户得到翻译后的外壳、设置、引导、MCP/worktree 管理器和扩展对话框。工具输出、服务器名、模型名和代码保持工具产生的原样。原生菜单标签来自 `menu.go` 中的 Go 表 `menuZh`，以英文标签为键，由 `menu_test.go` 对照 `lib/i18n.ts` 检查；菜单在 `mygo.App.OnLocaleChanged` 时重建。导入 mygo 的 zh-Hans 目录，用于角色菜单项和对话框按钮；macOS 包声明 `CFBundleLocalizations`，AppKit 自己的菜单项从下次启动起跟随应用语言。字典是增量的；新的英文文案安全回退。

**替代方案。** 中文优先（更窄）；仅英文硬编码字符串（后续 i18n 昂贵）；完整消息目录构建步骤（多一个语言过于复杂）；只给菜单用 mygo 目录（第二套目录、生成一个无人使用的 TS 模块，并带来安装程序和桌面条目的副作用）。

---

## ADR-016 — 用 AI Elements 和 shadcn 统一一套视觉系统，不用两套

**背景。** 第一版 UI 是一组定制 React 组件。看起来协调，但重新实现了消息气泡、附件、折叠、菜单、对话框和 toast，且不支持 Markdown 表格/数学/Mermaid。在手写层旁加入 shadcn 注册表组件会形成两套设计系统并重复原语。

**决策。** 在 Base UI 之上采用 shadcn 生成的组件面，并用 AI Elements 组合消息、气泡、trace、附件和标记。保持一套 token 词汇：应用前景（`fg`）、次要文本（`subtle`）、三级文本（`faint`）；shadcn 的 `muted` 是表面，永不用于文本。用 Streamdown 渲染正文，配官方 code（Shiki）、数学、CJK 和 Mermaid 插件。只在承载产品特定行为的地方保留定制表面（工具卡片、diff 视图、审批坞、变更面板）。

**后果。** 可访问性和焦点行为一致；定制组件更少。生成的注册表文件是应用代码，按应用代码审查。Markdown 块及其官方插件依赖是懒加载；Shiki 语法块按需加载。不使用 `components.json`，因为组件是复制而非构建时生成。

**替代方案。** 保留定制层（代码更多，可访问性更弱）；Radix（Base UI 旁第二套原语运行时）；替换所有组件包括工具卡片（会抹掉产品特定的密度和行为）。

---

## ADR-017 — 转录用 TanStack Virtual；直接依赖锁定最新精确版本

**背景。** 转录使用动态高度行：Markdown 表格、代码块、工具输出、图片和流式文本在挂载后改变高度。`react-virtuoso` 能处理，但项目统一用 TanStack 做虚拟化，且需要移除该依赖。仓库直接依赖锁定精确版本，且没有 git 历史。

**决策。** 用 `@tanstack/react-virtual` 配 `useVirtualizer`：`measureElement` 处理动态行高，`getItemKey` 绑定转录 ID，`overscan: 8`，`paddingStart`/`paddingEnd` 替代旧的页眉/页脚间距。TanStack 测量行并维护可见窗口。会话视口管理跟随状态。`ResizeObserver` 通过同一条路径处理追加行、Markdown/Shiki/图片延迟增高和视口尺寸变化。滚到距底部超过 100 px 时，停止跟随并显示「滚动到最新」按钮。在会话记录内按下鼠标主键或保留选区时，暂停自动跟随，不改变原跟随状态。

直接依赖在 `package.json` 中锁定精确版本；lockfile 提交。更新直接依赖会更新 lockfile，并要求 typecheck、测试、生产构建和相关浏览器表面检查。KaTeX 因其 CSS 作为直接依赖。`package.json` 的 override 把所有传递 KaTeX（`@streamdown/math`、`rehype-katex`、`micromark-extension-math`、`mermaid`）固定到同一版本，使标记与 CSS 始终匹配；override 的值是 `$katex`，跟随直接依赖版本。数学是浏览器冒烟测试的一部分。

**后果。** 转录只渲染可见窗口加 overscan（300 行测试台：挂载 16 行，底部距离 0），长会话不再挂载每一行。应用保留现有流式行为，不再用 Virtuoso。包不再包含 `react-virtuoso`。

**替代方案。** 保留 Virtuoso（否决：要求移除且有两套虚拟化栈）；手写窗口化（否决：动态测量和滚动锚定难以可靠）；固定高度行（破坏 Markdown、图片和工具输出）。

---

## ADR-018 — 代码和 Mermaid 使用官方 Streamdown 插件

**背景。** Markdown 表面需要语法高亮和 Mermaid 图表。PiS 曾为 Mermaid 包装 Pele，并考虑定制 Shiki 高亮器以减少语言块。Streamdown 已发布受支持的 `@streamdown/code` 和 `@streamdown/mermaid` 插件，带懒加载语法、控件、错误处理和经过测试的集成面。维护自定义渲染器重复这些工作，并在样式和流式行为上漂移。

**决策。** 在 Streamdown 的 `plugins` map 中直接使用 `@streamdown/code` 和 `@streamdown/mermaid`。不要将 Pele 或 Shiki 导入应用代码，也不要维护自定义代码高亮器。应用 CSS 限定在 Markdown 表面内，包括[紧凑悬浮操作栏](ux.zh.md#组件)。像以前一样使用 `createMathPlugin({ singleDollarTextMath: true })` 和 `@streamdown/cjk`。

**后果。** Markdown 依赖是懒加载；代码语法是懒加载块，仅在出现语言时获取，Mermaid 仅在出现图表时加载渲染器。包包含官方插件资源，而不是手工裁剪的语法集；这是受支持的优化边界。不要通过 fork 插件或删除语法块来"优化"，那会破坏任意代码围栏。移除 Pele 也移除了它的主题桥接和自定义错误回退。

**替代方案。** 保留 Pele 加 `@streamdown/code`（两套图表/高亮栈）；自定义 Shiki 高亮器（语法集更小但不受支持，代码更多）；无高亮（可读性更差）。

---

## ADR-019 — 转录中加载远程 Markdown 图片

**背景。** 助手输出和导入的会话可能包含 Markdown 图片。Streamdown 加固原始 HTML、`javascript:` 链接、`data:` 图片和 `file:` 图片，但会直接加载 `http(s)` 和协议相对图片源。阻止它们会破坏用户期待看到的截图、图表和提供方托管的图片；代理它们会给桌面应用增加网络服务。

**决策。** 保留远程图片加载。不加图片代理或逐图提示。链接仍需点击，因为应用拦截锚点导航，但图片不是链接。`data:` 和 `file:` 图片仍被渲染器阻止；工具和附件图片是独立的、受信的 `data:` 元素。

**后果。** 模型回复或来自另一台机器的转录可以让 webview 请求远程 URL，这会暴露用户 IP，并可探测机器可达的服务（例如 `http://127.0.0.1:...`）。这是接受的可用性权衡，不是沙箱保证。需要严格网络边界的用户必须使用操作系统、容器或 VM。更改渲染器前，在此记录新的图片行为。

**替代方案。** 阻止远程图片（破坏常见截图和提供方 URL）；代理所有图片（新服务和攻击面）；把图片渲染为链接（每张图多一次点击）。

---

## ADR-020 — 从 GUI 写入 pi 配置

**背景。** PiS 通过运行 pi 继承模型、提供商、技能、扩展、包和 MCP 服务器，但用户只能看到会话中已经显示的部分。修改默认值、添加兼容提供商或检查已发现的资源，只能编辑 pi 的 JSON 文件或运行 pi 的终端 `config` 界面。旧边界规定 PiS 永不写入 pi 的模型配置。用户要求在应用内完成同样的配置流程。

**决策。** 允许 brandy 读取 pi 在 `~/.brandy-agent/agent/` 中的个人配置，并仅在「pi 配置」对话框中明确保存后写入 `settings.json` 和 `models.json`。`mcp.json` 沿用现有流程。写入是原子的，保留 brandy 未编辑的字段，并且只在用户操作时执行。可编辑默认值、自定义提供商和模型、技能和扩展路径、包来源。包来源只是声明；pi 在会话启动时安装。已保存的提供商密钥写入 `models.json`，不会返回页面；`Inspect` 只报告是否存在密钥。brandy 仍不写 `trust.json`、`auth.json` 或会话内容。

用户级配置的指纹控制确认提示。保存更改会记录新指纹，因此外部修改配置前不会重复提示。

**后果。** 写入边界比以前更宽，必须保持明确：每个新写入都需要用户操作、保留未知字段的合并和测试。项目信任前，brandy 只列出项目级声明，不读取、编辑或遍历。pi 只在项目信任后加载这些声明。自定义提供商密钥在用户输入时经过一次渲染进程。密钥不保存在 brandy 设置中，不由 `Inspect` 返回，也不记录日志。

**替代方案。** 保持只读并链接到文件（否决：没有 GUI 配置）；嵌入 pi 的终端 `config` 界面（否决：为一个界面在 webview 中增加终端模拟器）；让用户在应用中编辑 JSON（否决：校验和范围写入更难做对）。

---

## ADR-021 — 只在明确信任的仓库中运行 Git

**当前范围。** 暂存和提交（ADR-042）经由同一道信任检查和 `run` 运行；提交另外针对签名和后台维护加固。

**背景。** 仓库配置可以指定 git 自行运行的程序：任何索引刷新都会运行 `core.fsmonitor`；`status` 会触发 `post-index-change` 等钩子，`restore` 和 `worktree add` 会触发 `post-checkout`；diff 会运行 textconv 驱动（`--no-ext-diff` 不关闭 textconv）。brandy 原先在打开文件夹后、信任对话框之前就运行 `git status`、`diff` 和 `ls-files`，因此打开下载的压缩包或他人的仓库就会执行其中的命令。

**决策。** 用户信任项目之前，brandy 不在其中启动 git。

- **Git 信任独立于 `Effective`。** 只有明确的决定才让 `trust.Info.GitAllowed` 为真：用户在 brandy 中信任了该文件夹，或 pi 的 `trust.json` 批准了它或其上级目录，且已批准的资源没有变化。仅因没有 pi 资源而视为受信的文件夹保留 `Effective`（pi 在那里没有可加载的内容），但不能运行 Git。信任这样的文件夹会记录其（为空的）资源指纹，之后新增资源时两者都需要重新确认。
- **不运行 git 查找仓库。** `workspace.FindGitRepo` 按 git 的方式向上查找，并使用 git 的有效性检查（HEAD、可访问的 `objects/` 和 `refs/`）；格式错误的 `.git` 文件或指向无效目录的 `.git` 文件会终止查找，与 git 一致。它给出仓库位置；对链接工作树或子模块，还给出存放配置的共享 Git 目录。如果漏判仓库，brandy 显示“不是 Git 仓库”，也不运行 git。`run` 会移除 `GIT_DIR`、`GIT_WORK_TREE`、`GIT_COMMON_DIR`、`GIT_INDEX_FILE` 和 `GIT_OBJECT_DIRECTORY`，让 git 找到同一个仓库。
- **信任以工作区为键。** 信任项目即信任包含它的仓库；对话框会写明该仓库。pi `trust.json` 对上级目录（例如 `~`）的批准会允许其下所有仓库运行 Git。不受信仓库的子文件夹需要单独决定。
- **在 brandy 中创建的工作树继承信任。** `git worktree add` 之后，brandy 为新路径记录源项目已批准的快照，不覆盖该路径已有的决定。pi 资源与已批准内容不同的检出会以“已变化”状态打开并重新询问。在别处创建的工作树或手动打开的文件夹与其他项目一样需要确认。
- **唯一的加固入口。** `internal/gitx/run.go` 是唯一启动 git 的非测试代码（有测试解析整个模块来保证）。每条命令都带 `-c core.fsmonitor=false -c core.hooksPath=<空设备>`，`diff` 带 `--no-textconv --no-ext-diff`，环境保留字面路径规格、关闭终端提示，并且除 `worktree add` 外设置 `GIT_NO_LAZY_FETCH=1`。`Files` 只在受信仓库中用 git 列出文件，否则遍历文件夹。

**后果。** 每个已有项目（包括没有 pi 资源的项目）的更改、差异、还原和工作树都需要确认一次信任。信任之前，文件搜索和 @ 提及通过目录遍历工作，不读取 `.gitignore`。受信仓库在 `status`、`diff`、`restore` 和 `worktree add`/`remove` 时仍会运行 clean、smudge 和 process 过滤器（包括 Git LFS）：关闭它们需要知道每个驱动名，也会破坏 LFS。git 2.36 之前会把 `core.fsmonitor=false` 当作钩子命令 `false`，只会运行 `/bin/false`。在部分克隆中，按需获取缺失对象的操作都被阻止，只有 `worktree add` 例外，因为它必须检出本地没有的 blob；此时信任之后仓库的 `core.sshCommand`、凭据助手和远程助手仍可能运行。git 2.44 之前忽略 `GIT_NO_LAZY_FETCH`，仍会照常获取。

pi 本身在 RPC 会话启动时不在工作文件夹中启动 git。在 pi 1.6.0 和 1.7.0 的包（`dist/bundle/cli.js`）中，`resource-loader` 通过文件系统查找 `.git`；工作文件夹中唯一的 git 调用是 `FooterDataProvider` 里的 `git --no-optional-locks symbolic-ref`，只有交互式 TUI 会创建它；`package-manager` 只在 `git:` 包的安装目录中运行 git。智能体通过工具运行的命令由审批和信任覆盖，不属于本决定。

**替代方案。** 继续运行 git，只加加固参数（否决：用户决定前仍会运行过滤器和今后新增的可执行设置）；用空配置运行 git（否决：破坏 LFS、`safe.directory` 和用户设置）；以仓库根目录为信任键（否决：信任存储和 `--approve` 以工作区为键，两个键会不一致）。

## ADR-022 — Windows 登录通过 charmbracelet/x/conpty 使用 ConPTY

**背景。** 应用内登录在终端中运行 `pi auth login`，因为 pi 需要终端。`creack/pty` v1.1.24 没有 Windows 实现（P-073），所以 Windows 版隐藏了应用内登录。Windows 10 1809 及以上提供 ConPTY。

**决策。** macOS 和 Linux 继续使用 `creack/pty`。Windows 在 `internal/auth` 的内部终端接口之后使用 `github.com/charmbracelet/x/conpty`（纯 Go，只依赖 `x/sys`，MIT 许可）。`auth.Supported()` 检查 `CreatePseudoConsole`；更早的 Windows 继续隐藏入口并链接到终端登录指南。进程生命周期按 P-074 和 P-090 处理。

**后果。** 新增一个只在 Windows 上编译的依赖。ConPTY 路径由运行 `internal/auth` 测试的 `windows-latest` CI 任务覆盖；发版前仍需在真实机器上验收登录。Windows 的输出经过 conhost，它会用转义序列重绘屏幕。brandy 用自己的 `CreateProcess` 在作业对象中启动登录进程（P-090），只有伪控制台来自 `charmbracelet/x/conpty`。

**替代方案。** `charmbracelet/x/xpty`（额外引入 `x/term` 和 `termios`，并替换已测试的 Unix 路径，没有收益）；`aymanbagabas/go-pty`（引入 `u-root` 和 `x/crypto`）；`UserExistsError/conpty` 和未发布的 `creack/pty/v2`（久未维护）；基于管道的登录（pi 需要终端）；由 brandy 收集密钥并写入 `auth.json`（违反 brandy 不写该文件的规则）；在新控制台窗口中运行 `pi auth login`（应用内看不到输出；若 ConPTY 未通过真机验收，作为后备方案）。

---

## ADR-023 — 统一的原子写入层；链接只由调用方跟随

**背景。** brandy 有四份「写临时文件再改名」的实现（应用设置、pi 配置、`mcp.json`、bridge 扩展），以及第五份用硬链接发布的实现（旧设置复制）。它们已经各自演变：改名后都不对目录落盘，bridge 不对文件落盘，权限各不相同，只有 pi 的 `settings.json` 加锁。同时保存两次 `models.json` 或 `mcp.json` 可能丢失其中一次修改。

**决策。** `internal/atomicfile` 是唯一替换文件的地方。`WriteFile` 在目标所在目录写隐藏的临时文件（`.<名称>.tmp-*`），准确设置权限并落盘，改名替换目标，再对目录落盘（Windows 无法为落盘打开目录，跳过）。`CreateFile` 用硬链接发布，从不替换。`WithLock` 是 pi 的 `<path>.lock` 锁目录协议（等待其他进程 2 秒，超过 30 秒的锁视为过期）；brandy 自己对同一路径的写入先在进程内排队，再取锁（P-112）。对 pi 的 `settings.json`、`models.json` 和 `mcp.json` 的读改写持有该锁。`atomicfile` 从不跟随符号链接，由调用方选择：pi 的个人文件解析链接并替换其目标（dotfile 用法），项目 `.pi/mcp.json` 在加锁和写入前解析目标并限定在工作区内，brandy 自己的文件替换路径本身。

应用设置（`~/.brandy-agent/settings.json`）只通过 `settings.Store.Update` 保存，它在每次写入前持有 `settings.json.lock` 重新读取文件，因此其他 brandy 进程或手动保存的修改都会保留。无法解析的文件，先用持锁时读到的字节复制出新的 `settings.json.corrupt-<UTC 时间>` 文件；损坏的 `settings.json` 保留到替换文件写入为止。启动时随后写入默认值；保存时先把修改应用到内存中最后一份正常的设置，修改被拒绝时不创建备份，也不动该文件。替换失败或中途退出时，损坏的文件仍在原路径，下次启动不会再从旧文件初始化设置。备份一旦存在即报告恢复。无法读取的文件从不被替换；存储报告错误并拒绝写入，直到之后的保存能读取它。两种情况前端都显示常驻提示，诊断中列出备份。

**后果。** 每次写入在崩溃或断电后要么是旧文件，要么是新文件。替换产生新的 inode：旧文件的所有者、ACL、扩展属性和硬链接不会保留，只保留 brandy 设置的权限。在 Windows 上，若目标的另一个句柄打开时未允许删除共享（其他读取者、杀毒软件），改名会失败；错误会显示出来，不重试。崩溃可能留下 `.<名称>.tmp-*` 文件或 `<名称>.lock` 目录；锁在 30 秒后被接管。

**替代方案。** 总是跟随链接（项目中的链接可能把写入引到工作区外）；从不跟随链接（破坏把 pi 配置放在 dotfile 仓库中的用户）；为 Windows 共享冲突加重试（尚无需要的证据）；用单实例锁代替重新读取应用设置（覆盖不了打包应用旁运行的 `bun run dev`）。这里否决的只是用单实例锁代替在文件锁下重新读取设置；brandy 现在出于另一个原因取得这把锁（ADR-039），设置仍会重新读取。

---

## ADR-024 — Dependabot 与 CI 漏洞扫描

**背景。** 仓库是 GitHub Free 上的私有仓库。代码扫描、CodeQL、SARIF 上传和 `dependency-review-action` 需要 Advanced Security 或 Code Security，因此不可用。Dependabot 告警和安全更新不覆盖 bun。此前没有依赖更新提议和已知漏洞扫描，`go.sum` 也不整洁。

**决策。** Dependabot（`.github/dependabot.yml`）每周对 Go 模块和 bun、每月对 GitHub Actions 提交分组更新，冷却期七天。mygo 在两个生态中都被忽略，因为 Go 模块和 npm 包同步发布。`scripts/audit.sh` 运行 govulncheck（为主机安装，对 GOOS linux、darwin、windows 分别运行）和覆盖全部依赖的 `bun audit`。未登记确认的符号级 Go 发现和 Bun 公告都会让扫描失败。暂时无法修复的公告在 `scripts/audit-allow.txt` 中登记并附跟踪 issue。只涉及夹具的公告可以按锁文件路径限定范围。扫描每次都打印匹配的条目，遇到过期条目时失败。`security.yml` 在修改依赖的 PR 上、在 `main` 上、每周和手动运行扫描，失败即阻塞。扫描需要网络和在线数据库，所以不放进 `scripts/check.sh`。`go mod tidy -diff` 在 `scripts/check.sh` 和 CI 中运行，`go.mod` 忽略 `node_modules`。

**后果。** 新公告会让 `main`、每周运行和依赖 PR 变红，直到修复或登记确认。Go 工具链、bun、mygo 和 govulncheck 版本需要手动更新。扫描失败的提交仍可能被发布，`scripts/release.sh` 不检查扫描结果。

**替代方案。** Renovate（需要在组织中安装 GitHub App，这个规模下没有收益）；GitHub 原生代码扫描和依赖审查（当前计划不可用）；把 govulncheck 作为 `go.mod` 的 `tool`（会改动 `golang.org/x/sys`、`x/net` 等随应用发布的依赖）；在提交 hook 中扫描（新公告会阻塞所有无关的本地提交，且扫描需要网络）；只扫描生产 npm 依赖（开发工具同样在开发者机器和 CI 上运行）。

## ADR-025 — 在 bridge 中进行一次性模型调用

**背景。** 生成会话标题（#68）以及之后的审批判断（#50）需要在对话之外向模型发一次请求。Go 从不调用模型，只在列出提供商的模型时解析提供商密钥（ADR-028）。pi 的 RPC 也没有补全命令。pi 本身没有标题功能；它自己的一次性调用（压缩和分支摘要）在 pi 进程内通过模型注册表发起。

**决策。** 一次性调用在 bridge 中通过 `ctx.modelRegistry.streamSimple` 发起，统一经 `internal/bridge/bridge.ts` 的 `callModelOnce`。它使用会话当前的模型，费用由用户的提供商承担。规则沿用 pi 的一次性调用：只请求一次、不重试，`cacheRetention: "none"`，每次新的 `sessionId`，推理模型用 `reasoning: "minimal"` 并多给 1,536 个输出 token，自身超时与调用方信号合并，`length` 停止因回答不完整而算失败。它返回带类型的失败（`no_model`、`timeout`、`aborted`、`error`、`length`、`empty`）而不抛出，且不记录提示、回答或错误文字。每个使用者只发送自己需要的文字，并设上限。自动生成会话标题是第一个使用者：新会话第一次运行结束后只尝试一次，发送第一条用户文字和最后一条助手文字，各至多 1,500 个码点；改名始终优先；失败时标题保持为第一条消息。「设置 → 会话」可以关闭此功能，默认开启，修改只对之后启动的会话生效。

**后果。** 这些调用由用户的提供商计费，不计入会话用量；用户指南和数据页写明了这一点。部分推理模型不理会 `minimal`，把余量都用在思考上，调用以 `length` 失败，功能随之跳过。没有 `modelRegistry.streamSimple` 的 pi 返回 `no_model`。新的使用者要在用户指南中写明它发送的内容。

**替代方案。** 由 Go 发起调用（Go 需要解析所有提供商的凭据，包括 pi 的登录凭据，并实现 pi 支持的每种模型 API；Go 只为模型列表解析密钥，见 ADR-028）；新增 RPC 命令（pi 没有，brandy 不修改 pi）；使用 pi 的 `retryAssistantCall`（后台附加功能不应重复付费请求）；在 `agent_end` 或 `turn_end` 时生成标题（不是最终状态：pi 可能还会重试、压缩或继续）；为恢复的会话补生成（为用户并非刚写的历史花费 token）；截断过长的标题（截断的标题不如第一条消息好读）。

---

## ADR-026 — 在 bridge 中做 AI 辅助审批

**背景。** #50 要求在默认权限和完全权限之间增加一档：由 AI 判断被标记的工具调用能否直接执行，高风险、无法判断或判断不可用的调用仍交给用户。pi 没有权限模式；审批由 bridge 负责（ADR-008、ADR-010），模型调用也只能在 bridge 中发起（ADR-025）。

**决策。** 自动授权（`auto`）是第三种按会话保存的模式。`tool_call` 中的顺序：计划模式拦截；开关关闭或完全权限直接运行；用户的 grant 直接运行；`classify(name, input)` 没有风险代码时直接运行；自动授权下，有底线代码则不经判断询问用户，命中 AI 放行缓存则运行，否则由 AI 判断；没有 UI 时拦截；否则弹出审批对话框。`classify` 是唯一的策略入口（#24 第 1 部分），检查全部规则和全部路径片段。路径片段从空白、`;`、`|`、`&`、`(`、`<`、`>` 或反引号之后开始，所以 `cat<~/x` 和 `echo x>>/etc/hosts` 都会被检查。反斜杠和盘符片段只在 Windows 上算路径，并用 `path.win32` 检查（`C:\…`、`\\server\…`、反斜杠相对路径）；在 POSIX shell 中 `\n`、`x\.env` 是转义。

底线（自动授权从不交给判断）：

| 代码 | 适用于 | 规则 |
|---|---|---|
| `privilege` | shell | 作为单词出现的 `sudo`/`doas`/`su`，包括在 `;`、`&`、`\|`、`(`、反引号或 `$(` 之后；PowerShell `-Verb RunAs`、`runas`；以及去掉引号和路径后名为 `sudo`、`doas`、`su`、`pkexec`、`run0`、`runas`、`gsudo` 的命令单词（`\sudo`、`"sudo"`、`/usr/bin/sudo`、`sudo${IFS}ls`），或由 `rg --pre`/`--hostname-bin` 运行的同名程序（`rg --pre=doas`） |
| `remote_script` | shell | `curl`/`wget … \| sh`、shell 运行 `$(curl …)`、`<(curl …)` 或反引号中的下载；PowerShell `iex`/`Invoke-Expression` 配合 `iwr`/`irm`/`Invoke-WebRequest`/`Invoke-RestMethod`；以及在 `curl`/`wget` 命令之后的管道阶段运行的解释器（`sh`、`bash`、`zsh`、`dash`、`ksh`、`fish`、`python*`、`node`、`deno`、`perl`、`ruby`、`php`、`pwsh`、`powershell`），或带 `curl`/`wget` 替换的解释器、`source`、`.`、`eval` |
| `system` | shell | `mkfs`、`shutdown`、`reboot`、`halt`、`poweroff`、`dd if=` |
| `fork_bomb` | shell | `:(){ … }` |
| `force_push` | shell | 带 `--force`、`--force-with-lease`、短选项组中含 `-f` 或 `+` refspec 的 `git push`，选项以空白、分隔符、`)`、反引号、引号或结尾收尾；以及 git 解析器读到的 `push`（跳过全局选项，如 `git -C . push -f`）带 `--force`、`--force-with-lease`、`--mirror`、短选项 `f` 或 `+` refspec |
| `credential` | 全部 | 敏感路径、glob、pi 凭据或凭据目录搜索 |
| `outside_write` | edit/write/multi_edit | 工作区外的路径 |
| `outside_write` | bash | 带工作区外路径、可能修改文件的命令（原始文字上的 `MUTATING_BASH` 模式，或解析器找到的写入文件的输出重定向，包括 `>\|f` 和 `>&f`） |
| `outside_write` | powershell | 任何工作区外的路径 |

「shell」指 bash 和 PowerShell，默认权限的规则本来就对两者生效。被标记的编辑一定落在底线上，所以判断只会看到 shell 命令和扩展工具，看不到编辑内容或文件内容。

**Shell 单词（#71）。** shell 规则采用失败即安全的并集。上表的每条正则规则照旧在原始命令上运行。随后一个小解析器（`analyzeShell`）把命令拆成简单命令：分隔符、管道（含换行续行）、`(…)`、`$(…)`、`<(…)`、反引号、注释、here-doc、`\`+换行、`$'…'`，以及 PowerShell 和 `cmd` 方言。带引号的参数、shell `-c` 之后的单词、`eval` 参数、`env -S` 字符串、here-doc 正文和 `cmd /c` 都按命令重新读取，至多 8 层；文字参数除外：`git commit|tag` 的说明，以及位于管道最后一段且没有重定向的 `echo`/`printf` 参数和 `grep`/`rg` 模式。命令单词的识别会跳过赋值、保留字和包装命令（`env`、`command`、`exec`、`nohup`、`time`、`nice`、`timeout`、`stdbuf`、`xargs`、`sudo`、`doas`、`pkexec`、`run0`）及其选项；包装命令带未知选项，或遇到 `case`、`function`、`coproc`、`select` 时，之后的每个单词都算候选命令。从参数中取命令运行的程序按一张表以同样方式读取（`find` 和 `fd` 从 `-exec`/`-execdir`/`-ok`/`-okdir`/`-x`/`-X` 之后、`parallel`、`ionice`、`chrt`、`taskset`、带 `-c` 字符串的 `flock`、`setsid`、`unbuffer`、`caffeinate`、`systemd-run`、`runuser`、`watch`、`nsenter`、`unshare`、`chroot`、`busybox`、`fakeroot`、`strace`、`ltrace`）；这类程序之后的文字命令，其带引号的单词仍按代码读取，所以加入这张表不会去掉任何询问。解析器只增加代码：上表的 `privilege`、`remote_script`、`force_push` 行，以及只在默认权限下询问的 `destructive:destructive_git`：`reset --hard`、`clean -f`、删除远程引用（`--delete`、`--prune`、短选项 `d`、`:ref`）、带 `--`、`-f`、`-m`、跟踪与进度之外的长选项，或带参数却没有 `--track`、`-t`、`-b`、`-B`、`--orphan`、`--detach` 的 `checkout`（`git checkout main`、`git checkout src/a.ts`；只有 `-` 和 `@{-N}` 例外），带 `-f`、`-m` 或表外长选项（`--discard-changes`、`--merge`、`--conflict`）的 `switch`，不是只带 `--staged` 的 `restore`，以及 `stash drop` 和 `stash clear`（与 git 一样，只从第一个参数精确读取子命令；被丢弃的 stash 不留 reflog 条目）。解析器还会为带 `--pre`、`--pre-glob` 或 `--hostname-bin` 的 `rg`（包括 `--pre=x` 形式；读取每个参数，`--` 之后也读）加上只在默认权限下询问的 `destructive:option_runs_program`，它本身不进底线，与 `xargs`、`sh -c` 一致；它指定的程序按名称计入 `privilege`。输出重定向由解析器读取（`>`、`>>`、`>|`、`>&文件`、`&>`、`<>`）；`2>&1`、`>&-` 这类描述符复制和关闭不算写入。默认权限对 `git stash pop`、`rebase`、`commit --amend`、`branch -D`/`-f` 和 `tag -d` 保持静默：它们都能从 reflog 或 git 打印的 id 恢复，`stash pop` 无法干净应用时会保留 stash。策略看不到引用和文件，而没有同名引用时 `git checkout <name>` 会覆盖路径 `name`，所以不带分支选项的参数都询问；`git switch` 从不接受路径，保持静默。git 子命令接受长选项的唯一前缀（`--har` 即 `--hard`），所以长选项按 git 的方式匹配：破坏性选项按前缀匹配，允许表中的选项精确匹配，允许选项的缩写算未知选项。删除不放进底线，因为它写明了要删除什么，判断可以对照用户的请求。在 Windows 上，`$env:USERPROFILE`、`${env:USERPROFILE}`、`%USERPROFILE%`、`$USERPROFILE`、`${USERPROFILE}`、`$env:HOME` 展开为主目录。在 Windows 上，bash 工具（Git Bash）像 PowerShell 一样查找程序：不区分大小写，去掉 `.exe`、`.com`、`.cmd` 或 `.bat`，带引号路径中的 `\` 是分隔符。正则规则还会读取把顶层命令单词按这种方式拼写后的命令（`RM.EXE -rf x`、`"C:\…\rm.exe" -rf x`，以及 PowerShell 中的 `npm.cmd install`）；文字参数保持精确名称：命令单词折叠前后不同的命令没有文字参数。`winpty` 是包装命令。

正则命中只在 bash 工具上、并且整条输入（去掉首尾空白后）是一个由字面单词组成的简单命令时才可能去掉：完整解析；引号外没有 `;`、`&`、`|`、换行、回车、重定向、here-doc 或 here-string、`$`、反引号、反斜杠、`(`、`)`、`{`、`}`、通配符（`*?[]`）、`~` 或 `#`，引号内没有 `$`、反引号、反斜杠或换行；第一个单词不是 `NAME=value` 赋值。此时适用两种证据：**message**（`privilege`、`recursive_removal`、`system`、`raw_disk_write`、`recursive_permission`、`package_change`、`package_install`）——命令单词就是 `git`、子命令是 `commit` 或 `tag`，关键词位于 `-m`/`--message` 的值中；或命令单词就是 `echo`、`printf`、`grep`、`rg`，关键词位于其参数中（模式和路径都算：这些命令不执行任何参数）；**git**（`destructive_git`、`force_push`）——命令单词就是 `git`，没有任何全局选项，子命令是 `push`、`checkout` 或 `restore`，所有选项都在该子命令的表中且不具破坏性；`checkout` 还必须带 `--track`、`-t`、`-b`、`-B`、`--orphan` 或 `--detach`，否则其参数可能是会被覆盖的路径（`git checkout --quiet .`）。通过自身选项执行文字的文字命令没有 message 证据：任一参数以 `-v` 开头的 `printf`（bash 会求值数组下标，如 `-v 'a[$(sudo ls)]'`），以及带 `--pre`、`--pre-glob` 或 `--hostname-bin` 的 `rg`（rg 会运行这些选项指定的程序；它不接受长选项缩写）。这些选项按去掉引号后的单词判断，所以 `printf "-v" …` 也算。`remote_script` 和 `fork_bomb` 从不去掉，说明中的 `destructive_git` 和 `force_push` 命中也不去掉（`git commit -m "undo git push -f"` 会询问）。其他命中一律保留 main 的询问，包括注释中的命中和复合命令（`git push origin main && ls -f`、`echo x; rm -rf /`、`echo "rm -rf x" | sh`）。PowerShell 从不去掉。底线代码（`privilege`、`system`）只会经 message 证据消失，而 message 证据只存在于命令单词是不执行任何参数的文字命令的单条字面命令；真正的 `sudo`、`shutdown` 或 `dd if=` 是命令单词本身，或位于复合命令、包装命令中，所以保留底线。去掉命中会整个去掉该风险，所以 `grep -rn shutdown src` 在自动授权下也不经判断直接执行。不变量是：除 `explain().suppressed` 列出的代码外，风险 ⊇ main，底线 ⊇ main。测试 `no regression from main` 用之前策略的冻结副本（`internal/bridge/testdata/policy-<sha>.ts`）在生成的语料上检查它，另有一张表列出所有审查输入（必须继续询问），以及现在静默的命令的完整清单。计划模式使用同样的证据：`MUTATING_BASH` 的模式命中会被拦截，除非 message 证据能解释它（按每条规则自己的证据种类，所以文字中的 `destructive_git`、`remote_script`、`fork_bomb` 命中仍会拦截）；任何解析器发现、命令中任意位置会修改文件、且后面带参数或由 `xargs` 这类包装命令运行的命令单词（`touch`、`mkdir`、`mv`、`cp`、`rm`、`ln`、`tee`、`truncate`，包括 `$(touch f)` 和 `\mv`；`git log -S "rm"` 中带引号的单个命令名是搜索词）、写入文件的输出重定向、修改类 git 子命令，以及带 `-d`/`-D`、`-f`、`-m`/`-M`、`-c`/`-C` 或对应长选项及其缩写的 `git branch` 也会拦截。计划模式还按一张逐程序的表（`WRITERS`，行与 `WRAPPERS`、`RUNNERS` 同为 `WrapperSpec` 类型）拦截选项或子命令会写文件、或运行命令行给出的代码的程序：`sed -i`/`--in-place` 或带 `w`/`e` 的脚本；`dd of=`、除列出和比较外的 `tar`、除列出/测试/打印外的 `unzip`、`zip`、除 `-t` 外的 `cpio`、除列出和试运行外的 `rsync`、除 `--dry-run` 外的 `patch`；`curl` 的输出文件、除 `--spider` 和 `-O -` 外的 `wget`；`sort -o`、`shuf -o`、`uniq <输入> <输出>`、除 `-c`/`-t`/`-l` 外的压缩程序、`split`、`csplit`、`mktemp`；`strace`/`ltrace`/`time -o`、`find -delete`/`-fprint*`；`chmod`/`chown`/`chgrp`/`install`/`mkfifo`/`mknod`/`shred`/`unlink`/`rmdir`；不只是检查的格式化和修复工具（`gofmt -w`、`prettier --write`、`eslint --fix`、`black`、`ruff format`、`rustfmt`、`cargo fmt`、`clang-format -i`、`biome … --write`、`deno fmt`、`bun fmt`）；按只读子命令允许表判断的包管理和工具链变更（npm 接受缩写；`yarn <脚本>`、`pnpm <脚本>` 和 `bun <文件>` 与 main 一样运行脚本，除非这个名称有写入行：`yarn prettier --write .` 会拦截；子命令前有行中未列出的选项时拦截，因为它可能把子命令当作值）、`pip install`、`python -m venv`、`go get`、`cargo add`、`uv sync`、`uvx`、`poetry add`；会写入的 git 子命令（`init`、`clone`、带值的 `config`、`worktree add`、`branch <名称>`、写入本地引用的 `fetch`、`gc`、`--output`、`hash-object -w`、对象底层命令、`filter-branch`、列出之外的 `lfs`、`status`/`diff` 之外的 `rerere` 等；整条输入只是一个 `tag -l`、`stash list`/`show` 或 `apply --check`/`--stat` 时运行）；`script <文件>`；以及通过 `-c`/`-e`/`-r`、`-Command` 或 stdin 交给解释器的代码（`python3 -c`、`node -e`、`perl -e`、`cat x | python3`）。接受缩写的程序，其会写入的选项按前缀匹配，放行的选项精确匹配。从普通命令的带引号参数重新读取出的单个命令名是搜索词（`find . -name "node"`）。按路径运行的程序（`python3 x.py`、`npm test`、`go build`、`make`）仍会运行。默认权限、自动授权和底线不读取这张表。在 PowerShell 中，计划模式按动词读取 cmdlet：只读取或显示的批准动词可以运行；其他批准动词一律拦截，除非 cmdlet 带不加引号的 `-WhatIf` 运行。`CMDLETS` 列出动词会误导的 cmdlet（`Set-Location` 只读；`Out-File`、`Invoke-Item` 和 `Invoke-WebRequest -OutFile` 会写入），`CMDLET_ALIASES` 列出写入类 cmdlet 的别名；别名只在单独的名称上生效（`sc.exe` 是程序），同时也是程序名的名称，按任一种读法会写入就拦截。PowerShell 参数接受唯一前缀和 `:值`，带引号的单词从不是参数。`[IO.File]`/`[IO.Directory]` 中只读成员以外的成员、`[IO.Compression.ZipFile]` 中 `OpenRead` 以外的成员、`IO.StreamWriter`/`FileStream`，以及带有修改文件的成员名（`Delete`、`MoveTo` 等）的 `ForEach-Object` 会被拦截。修改文件的 `cmd` 内置命令（`del`、`copy`、`move`、`ren`、`md`、`rd`、`mklink`）会被拦截。计划模式把 PowerShell 脚本块和分组解析为所在命令的参数，读取赋值之后的命令（`$null = New-Item d`），把 `Write-Host`/`Write-Output`/`echo`/`Write-*`/`throw` 的参数当作文字（命令单词为单独名称的单条字面命令有 message 证据，与 bash 中的 `echo` 一样），并允许重定向到空设备（`/dev/null`；不加引号的 `$null`；Windows 上 PowerShell 和 `cmd` 中的 `NUL`）。这些都只在计划模式中生效：默认权限仍重新读取 PowerShell 文字并询问，底线仍读取每个输出重定向。Windows 程序（`reg`、`icacls`、`cipher`、`bcdedit`、`schtasks`、`sc`、`fsutil`、`robocopy`、`xcopy`、`attrib`、`winget`、`choco`、`scoop`、`msiexec`、`certutil` 等）在所有 shell 中按只读允许表（`WINDOWS_WRITERS`）判断。策略把宿主的平台交给计划模式（`planBlocks`），所以计划模式下同样折叠 Windows 命令名。因此默认权限标记为破坏性的命令，计划模式一律拦截。计划模式和工作区外路径底线有意以不同方式读取文字。计划模式问的是工作区是否会改变，文字参数中的命中可由 message 证据解释；底线问的是工作区外的路径，读取原始模式。所以 `grep -rn rm /etc` 在计划模式下可以运行，在自动授权下仍直接询问用户。

**按解析结果判断的命令规则（#334）。** `rm`、`chmod`、`chown`、`dd`、系统命令和包命令的原始规则按文本匹配程序名和子命令，所以引号或转义能把命令藏起来：`npm "i" -g x`、`"npm" i -g x`、`n\pm i -g x`、`npm $'i' -g x`、`yarn 'global' add x`、`"rm" -rf build`、`'pip' install x`、单词之间的续行，以及 PowerShell 的 `& "npm" i -g x`、``npm `i -g x`` 和 `Start-Process npm 'i -g x'`。给每种引号写一条正则会重蹈 P-081，所以这些规则现在同时在解析器给出的单词上运行（`commandRisks`），做法与提权命令名相同：程序是 `walk` 找出的命令单词（包装命令之后，覆盖每个简单命令、子 shell、命令替换和重新读取的字符串），子命令和选项取其后各单词去掉引号后的值。它们添加与原始规则相同的规则 id，从不去掉。子命令是第一个不是选项的单词；如果这个单词可能是前一个选项的值（`npm --prefix dir install`、`yarn --cwd dir global add x`），下一个单词也算，因为多问一次是代价更小的错误。`--` 之前没有能确定为子命令的单词时，`--` 之后的第一个单词也算（`npm -- i x`）。`npm test -- -g update` 中的 `-g` 是传给脚本的，但原始文本的全局安装规则仍会询问：去掉这次无害的询问需要再加一种证据。`npx`、`pnpx`、`bunx`、`npm exec`/`x`、`pnpm exec`/`dlx`、`yarn exec`/`dlx`、`bun x` 和 `corepack <工具>` 把同样的检查传给它们运行的命令，带版本时也一样（`npx npm@latest i -g x`、`corepack pnpm@9 add -g x`）；PowerShell 的 `Start-Process`（`start`、`saps`）和 `cmd` 的 `start` 按它们启动的命令重新读取。PowerShell 中组后面的单词（`& (gcm npm) i -g x`）读两遍：像以前一样作为单独的命令，以及作为未知命令的参数（`Analysis.grouped`），所以不会丢失对它们的检查。解析器读不出的程序名（变量、命令替换、ANSI-C 转义、通配符、PowerShell 的 `& (…)`）可能是任何程序：其参数按 npm、pnpm、yarn、bun 的参数读取，是 `-r` 和 `-f` 时还按 `rm` 的参数读取；读不出的子命令（`npm $verb x`）算作包变更。`case $x in` 和 PowerShell `foreach ($x in …)` 中的值，以及 `[` 命令，不算这类程序名；程序名未知时，`in`、`a`、`r` 不按安装别名读取。同一遍检查还会询问此前静默、但会改动整台机器的命令：`link`、全局和本地的 `uninstall` 各别名（本地的 `npm uninstall x` 与 `npm remove x` 一样询问）、`npm|pnpm|yarn config set`（执行 `npm config set global true` 之后，已保存的 `npm install x` 会变成全局安装）、`pnpm env use`、`pnpm setup`、`bun upgrade`、`corepack enable`/`disable`/`prepare` 和 `corepack install -g`，设置 `npm_config_global`、`npm_config_location` 或 `npm_config_prefix`，以及其他生态的安装器（`pipx`、`uv tool`、`gem`、`go install`、`deno install -g`、`volta`、`nvm`，以及 `pip`、`brew`、`cargo` 的卸载）。这些规则的命中与对应的原始命中一样，在 `outside_write` 底线中算作写入。原始文本的全局安装规则改为对分隔符之间的每一段从第一个程序名起扫描一次，耗时与输入长度成线性（原先的正则处理 64 KB 需要数秒）；`FORCE_PUSH` 仍是正则。读不到的情况见[功能](features.zh.md#审批与计划模式)和下一段。

静态分析不解析变量（`a=sudo; $a`、`${x:-sudo}`、`x=$(curl u); sh -c "$x"`）、别名、函数、花括号展开（`{sudo,ls}`）、`git -c alias.x='!sudo ls' x`、`git -c core.sshCommand=…`、`--exec-path`、`GIT_*` 环境变量覆盖、`curl u > x && bash x`、`powershell -EncodedCommand`、ANSI-C 转义（`$'\x73udo'`），也不读取引号嵌套超过八层的代码；main 对这些同样不询问。未解析的 `$x` 只在作为程序名、后面跟着包子命令或 `-r` 和 `-f` 时询问。解释器运行静态规则读不到的代码；计划模式拦截命令行和 stdin 中的代码，不拦截按路径运行的脚本。计划模式拦截的是无意的修改，不是有意绕过它的命令：编码或间接的代码（`printf '\x74ouch f' | (sh)`、`python3 /dev/stdin <<<'…'`、`bash <(echo 'touch f')`、`xargs sh -c '…' {}`）、通过配置或选项运行的程序（`git -c core.fsmonitor=…`、`git fetch --upload-pack=…`、`git grep -O…`、git 别名、`rsync -e`/`--rsh`/`--rsync-path`、`~/.curlrc`、`~/.wgetrc`）、传输和附带文件（`curl -T`、`curl --ssl-sessions`、`curl -w '%output{f}'`、`wget -b`、`wget --hsts-file`）、按路径运行的脚本和工具（`make`、`go build`、`cargo build`、会先同步环境的 `uv run`）、`eslint --cache`，计划模式不读取的 PowerShell 代码（`(Get-Item f).Delete()` 这类实例方法、`Add-Type` 的 C# 代码、COM 对象、`Invoke-CimMethod`/`Invoke-WmiMethod`、`& $cmd`，以及运行时拼出来交给 `Invoke-Expression` 的字符串）、不在表中的程序（`git pack-objects`），以及由配置重定向的输出（`RIPGREP_CONFIG_PATH`），都仍会运行。

判断通过 `callModelOnce` 发起：会话模型、512 个输出 token、与 `ctx.signal` 关联的 8 秒超时。输入是一个作为数据包起来的 JSON 对象：工具、命令或工具输入的 JSON（至多 2 KB；更长时以 `too_long` 询问，从不判断被截断的调用）、风险代码、工作区、操作系统和最后一条用户消息（作为上下文：在字符边界截到 1 KB 并标注 `[truncated]`）。回答必须恰好是 `{"decision":"allow"|"ask","risk":"low"|"medium"|"high","reason":"…"}`，理由至多 160 个字符；只有 `allow` 且 `low` 才运行。判断从不拒绝。超时、提供商错误、`length`、空或格式不对的回答、没有模型都会附说明询问；不重试，也不改变模式。运行被停止（`ctx.signal`）时返回 `Cancelled.`，不弹对话框。

AI 放行按工具和判断看到的那个字段（shell 工具的命令，其他工具的整个输入 JSON）存放，而不是按 grant key，所以放行不会覆盖在 grant key 之外的字段上不同的调用。它们存在与用户 grant 分开的表中，只在内存，每次切换模式和会话启动时清空；判断字段相同的调用在判断进行中共用一次判断，过长而无法判断的调用从不命中缓存，模式切换后才完成的判断不进缓存。每次 AI 放行（无论是否命中缓存）都追加一条 `brandy-agent-approval` 自定义条目（`toolCallId`、`tool`、`risk`、`reason`、`model`、`cached`），它不进入模型上下文，在工具卡片上显示为标记。对话框打开时切换模式不会关闭它：它的回答决定这一次调用，新模式从下一次调用起生效。

审批对话框携带结构化请求（#24 第 2 部分）：select 标题首行为 `brandy-agent:approval`，第二行是一行 JSON，含工具、目标、风险与底线代码以及判断说明。前端翻译代码，把模型给出的理由作为数据显示。`DialogDock` 中按选项文字匹配的逻辑已删除：bridge 随应用发布并做版本校验，所以没有标记的 select 一律是普通问题。

**后果。** 自动授权下被标记的调用要等待 0.5–3 秒，并在用户的提供方产生一次小请求，不计入会话用量；用户指南和数据页列出了发送的内容。判断是便利层，不是边界：被提示注入的模型只能放行底线之外的调用，而什么能到达判断仍由默认权限的启发式规则决定。超过 1 KB 的最后一条用户消息只按前 1 KB 判断。不理会 `minimal` 的推理模型可能以 `length` 失败，每次都询问。

**替代方案。** 判断每一次调用，包括静默调用（增加费用和延迟而无收益）；允许判断拒绝（违背 ADR-010 的不自动拒绝）；带内容判断编辑（会发送文件内容；改由底线覆盖工作区外和敏感编辑）；单独的判断模型设置（等到出现费用反馈再做）；先截断长命令再判断（隐藏的尾部可能携带风险）；把底线作为给模型的建议（提示注入可以绕过）。

---

## ADR-027 — 用 hujson 在原文件上修改 models.json

**背景。** pi 读取 `models.json` 时接受 `//` 注释和尾随逗号（加载器在 `dist/utils/json.js`，不接受块注释）。brandy 的写入器先解码文件，再用 `json.MarshalIndent` 写回，因此新增、编辑或删除提供商都会去掉全部注释、按字母重排键并重新排版。唯一的提示是对话框中的一条英文警告（#40）。所有者决定 brandy 必须保留注释，而不是在丢弃前询问。

**决策。** 写入 `models.json` 时修改原始字节。持有 `models.json.lock` 期间，brandy 只读取一次文件。brandy 的 pi 兼容读取器（`jsonx.StripJSONC` + `parseObject`，与 pi 的加载器行为一致）判断文件是否有效，并给出旧值。现有的 `saveProvider`/`RemoveProvider` 代码计算新值，新值经 `json.Marshal` 规范化，使数字按原文比较。`jsonx.Patch` 把差异转换为 RFC 6902 操作（新的对象键追加在末尾；元素都是带唯一 `id` 的对象的数组按 id 匹配，所以调整顺序是移动，重命名是删除加添加），`jsonx.ApplyPatch` 用 `github.com/tailscale/hujson` 逐个应用。每个操作之后只重写空白：插入或移动的值前面的缩进（照搬相邻元素）、新成员冒号后的空格、父级的结束行，以及父级原有的尾随逗号状态。hujson 会把被删除或移动的值留下的注释接到下一个注释块前面，并去掉两者之间的空行；brandy 会把这些空行放回去，这样之后的操作不会把用空行隔开的分组注释当成相邻元素的注释。全文使用 CRLF 的文件保持 CRLF，插入的值也一样。它自己从不写入、移动或删除注释字节。注释归属由 hujson 决定：紧挨在值上方（中间没有空行）的注释块，以及值同一行后面的注释，随值移动。brandy 从不调用 hujson 的 `Format`、`Standardize` 或 `Minimize`。修改后的字节必须用同一个读取器解码回新值，否则不写入。没有操作就不写入。保存只改动页面改过的内容（#131）：页面显示的每个字段都与页面读取时文件中的值比较，相同的字段保留原始值，`thinkingLevelMap` 只写入值有变化的级别，因此未修改就保存不产生任何操作。页面会发送每个模型载入时的 id（`prevId`），使重命名的模型保留其他字段；页面还会发送它载入的提供商条目的哈希，如果该条目之后被修改，保存会被拒绝。缺失、为空或只含空白的文件从 `{}` 开始。`settings.json` 仍用纯 JSON 写入器：pi 也把它写成纯 JSON。

**后果。** 新增、编辑和删除都保留注释、尾随逗号、键顺序、缩进和未改动数字的原文。删除提供商或模型时删除它自己的注释；紧挨在第一个提供商上方的分组注释会随它删除，除非中间有空行。重命名模型会保留它的字段，但去掉附在旧 id 上的注释，因为补丁按 id 匹配模型；#131 之前重命名还会丢掉模型的未知字段。brandy 无法显示的值（`"reasoning": false`、`128000.5`、`"16k"`、数字形式的思考级别）在用户编辑对应字段之前保持不变。读取器拒绝的文件、hujson 无法应用的修改都不会改动文件，并原样显示错误（`parse models.json: …`、`edit models.json: …; edit it by hand`）。空的 `models.json` 不再是读取错误。应用多链接一个 Go 模块（BSD-3-Clause，已列入 `reviewedGoModules`）。pi 修改加载器时，需要对照它重新检查 `jsonx.StripJSONC`。

**替代方案。** 写入纯 JSON 前询问（所有者否决：注释仍会丢失）；写入纯 JSON 并保留备份（配置多了一份副本）；用 `hujson.Format` 格式化整个文件（会用制表符和对齐重写用户的排版）；手写 JSONC 编辑器（代码比基于 hujson 的补丁层更多）；按位置匹配重命名的模型（关于旧 id 的注释会留在另一个模型上）。

---

## ADR-028 — 由 Go 获取提供商的模型列表

**背景。** 添加自定义提供商时要逐个手动输入模型 ID，既慢又容易出错（#8）。大多数提供商都公开模型列表：OpenAI 兼容端点在 `GET <baseUrl>/models`，Anthropic 在 `GET <baseUrl>/v1/models`（Anthropic SDK 会自己加 `/v1`，所以 pi 的 Anthropic 基础 URL 不带它）。提供商表单的草稿（API 类型、基础 URL、密钥）尚未保存，pi 无法列出它；`pi --list-models` 也只列出已配置的模型。

**决策。** 用户点击「获取模型列表」时，`internal/piconf` 的 `PiConfig.ListModels` 从 Go 发出这一个列表请求。支持 `openai-completions` 和 `openai-responses`（OpenAI 格式，`Authorization: Bearer`，`data` 数组或顶层数组）以及 `anthropic-messages`（`x-api-key`、`anthropic-version: 2023-06-01`，通过 `after_id` 每页 1,000 个）；其他 API 类型直接返回 `unsupported_api`，不发请求。密钥沿用 pi 的规则：输入的密钥去掉首尾空白；`$NAME` 和 `${NAME}` 读取 brandy 的环境变量（pi 会话继承同一环境），空变量视为未设置；拒绝 `!command` 形式的密钥或请求头（`command_value`）：表单里获取列表时运行命令出人意料且慢，用户可以临时直接输入密钥。编辑已有提供商时，草稿密钥留空就使用已保存的密钥，但只限草稿基础 URL 与已保存 URL 同源；已保存的 `headers` 和 `authHeader` 无论密钥来自哪里都遵循同一同源规则。同源判断只有一个函数（协议和主机名转小写，443 和 80 补为默认端口，其他都不规范化），同时用于这条规则和重定向检查：最多 3 次重定向，且都不能离开最初的源。拒绝带用户信息的基础 URL，因为 Go 会把它作为 Basic 认证发送。代理与 pi 一致：`http_proxy`/`HTTP_PROXY`、`https_proxy`/`HTTPS_PROXY`（未设置时退回 http 代理）、`no_proxy`/`NO_PROXY`，大写变量未设置时使用 pi 的 `httpProxy` 设置；TLS 信任系统根证书和 `NODE_EXTRA_CA_CERTS`。限制：每次调用 20 秒，连接和 TLS 握手各 10 秒，等待响应头 15 秒，总共读取 16 MiB，10 页，5,000 个 ID（超出时 `truncated`），ID 不超过 200 个字符且不含控制字符。结果是由页面翻译的问题代码；提供商自己的错误信息会脱敏（密钥、请求头值及其 URL 转义形式、Bearer 令牌、`sk-` 密钥）并截断到 300 个字符。从不返回带有 URL 的原始 Go 错误，这条路径也不写日志。包含解析后的密钥、请求头值或其中以空格分隔的部分（例如 `Bearer` 后的令牌；至少 16 字节；网关请求头中 `anthropic` 这类更短的值会误删真实 ID）的 ID 或名称会被丢弃，回显密钥的提供商无法把已保存的密钥交给页面。草稿变化或表单关闭时，页面通过 mygo 的中止信号取消调用。勾选的 ID 只修改草稿；保存仍走 `SaveProvider`，默认模型不受影响。

**后果。** Go 现在会为这一个请求在内存中解析提供商密钥，不保存、不记录、不返回。页面本来就在信任边界之内：它通过 `respondUI` 回答审批，也能用 `SaveProvider` 保存新的基础 URL 或 `!command` 密钥，再由 pi 发送或运行。因此同源、不运行命令和脱敏规则防的是用户失误和意外泄露（主机变了、提供商回显密钥），而不是被攻破的页面。提供商在错误信息里回显变换过的密钥（例如 base64）时无法识别。Go 从不代理 localhost 和回环地址，而 pi 的 undici 只要 `NO_PROXY` 没有列出它们就会代理：设置了代理时，从本地服务获取列表可能成功，而同一提供商的对话随后经代理失败。把 `localhost`（和 `127.0.0.1`）加入 `NO_PROXY` 后两者都直连。使用其他列表格式的网关（Ollama 的 `/api/tags`）显示 `not_found` 或 `bad_response`，用户像以前一样手动添加模型。

**修订（#130）：声明的参数。** 列表中的模型还带上条目声明的上下文窗口、输出上限和推理标记（`internal/piconf/listparams.go`），从列表添加的模型因此会预填这些值。已知字段名按固定优先级读取（上下文：`context_length`、`context_window`、`max_context_length`、`max_model_len`、`max_input_tokens`、`top_provider.context_length`；输出：`max_output_tokens`、`max_completion_tokens`、`top_provider.max_completion_tokens`、`max_tokens`）；第一个存在且不为 `null` 的字段就是声明，`null` 表示未声明。推理只由明确的声明打开：`reasoning`、`capabilities.reasoning`/`thinking`（`true` 或 `{"supported": true}`）、列出 `reasoning` 或 `thinking` 的 capabilities 列表，或含 `reasoning`、`reasoning_effort`、`include_reasoning` 的 `supported_parameters`。无效值（不是数字、不是正数、不是整数、超过 100,000,000、不是布尔值的标记、嵌套结构不符）不会被其他字段或默认值替换：该字段留空，模型带一条问题（字段、键路径、代码）；超过声明上下文窗口的输出上限也不预填。读不出的值只丢弃这一项参数，不丢弃模型。凭据边界不变：参数只是整数和布尔值，问题的键路径来自 brandy 自己的表，值只是最多 32 个字符的 JSON 数字文本（更长的文本直接丢弃而不截断，以免截断后的回显密钥躲过检查），包含已解析的密钥时丢弃，因此提供商的字符串不会经由它们到达页面。

**修订（#175）：输入模态。** 列表中的模型还带上条目声明的输入模态，从列表添加的模型因此可以保留图片输入。依次读取 `modalities.input` 和 OpenRouter 的 `architecture.input_modalities`；列表就是最终声明，只保留其中的 `text` 和 `image`。两者都不是列表时，`supports_vision: true` 补上 `image`。其他形状的值忽略。纯文本声明不写入任何内容，因为 pi 默认就是 `text`；只有声明了 `image` 才写 `input`。模型编辑器提供同一字段，输入框在当前模型不含 `image` 且附加图片时提示，这条路径的任何部分都不按模型名推断能力。`input` 只写入 brandy 自己的两个值，提供商的字符串仍不会经由它到达页面。

**替代方案。** 在 webview 中 `fetch`（受 CORS 限制，密钥会出现在开发者工具的网络日志中，已保存的密钥也得交给页面）；bridge（需要正在运行的会话，而对话框不需要）；`pi --list-models`（只列出已配置的模型）；mygo 的系统代理查询（pi 不使用系统代理，列表可能能获取而对话失败）；像 pi 一样运行 `!command` 密钥（由表单获取操作启动命令）。

## ADR-029 — 伙伴采用 pi 的 agent 文件

**背景。** brandy 把伙伴（UUID、名称、角色提示词、头像）保存在自己的 `settings.json` 中，只有 brandy 能用（#9）。pi 生态有一套 agent 定义约定：一个 agent 一个 Markdown 文件，YAML frontmatter 写 `name`、`description`、`model` 和 `tools`，正文是系统提示词。核心 pi 1.7.0 不读取这些文件（`dist/` 中没有加载 `agents` 目录的代码，信任资源中也没有 `agents`）。读取它们的是 pi 的示例扩展 `subagent`（`examples/extensions/subagent/agents.ts`）：从 `getAgentDir()/agents` 和最近的 `.pi/agents` 读取平铺的 `*.md`，`name` 和 `description` 不都是字符串的文件会被跳过，项目 agent 按名称覆盖用户 agent。

**决策。** `internal/companions` 把每个伙伴保存为这样的文件。用户文件在 `<PI_CODING_AGENT_DIR>/agents`（`~/.brandy-agent/agent/agents`），brandy 启动 pi 时 pi 的扩展也读取这里。项目文件放在最近的 `.pi/agents`（#270 从 `.brandy-agent/agents` 迁回，以与 pi 生态和 subagent 扩展共用目录），只在受信项目中加载；该目录是信任资源。brandy 不读取终端 pi 的 `~/.pi/agent/agents` 或 `~/.agents/agents`，与不导入终端 pi 配置的边界一致。brandy 应用 `name`、`description` 和正文；`model`、`tools` 和其他键保留但不应用（按伙伴屏蔽 pi 提示词段的设置保存在索引中，见 ADR-033）。brandy 总是写出 `description`（必要时为空），以免 pi 的扩展跳过该文件。UUID 和头像保存在 brandy 的索引 `companions.json` 中，因为文件名和 `name` 都可能变化。frontmatter 用 `go.yaml.in/yaml/v3`（MIT 和 Apache-2.0）解析；切分规则与 pi 的 `extractFrontmatter` 逐字节一致，只做切分的 bridge 与 Go 共用一套测试语料。编辑只替换 `name`、`description` 的值所在的行和正文，并像 `models.json` 的编辑（ADR-027）一样读回检查（其他键和注释行不变）。索引损坏时阻止写入，直到用户重置，因为头像只存在于索引中。设置中的列表在启动时迁移一次并原样保留；`companionsMigrated` 记录迁移已完成。

**后果。** 用户目录和项目 `.pi/agents` 中的伙伴对 pi 的 agent 类扩展均可见，手写的文件在窗口重新获得焦点时出现在 brandy 中。已受信任且含有 `.pi/agents` 的项目需要重新审核一次。pi 的示例会修剪正文，所以迁移后的提示词会去掉首尾空白。少见的 YAML 写法（flow 映射、缩进的顶层键、带锚点的 `name`）会被拒绝并提示「edit it by hand」。改名和删除涉及两个文件和索引，没有事务；崩溃会留下孤立文件，显示为重名或未索引的伙伴，不会丢失数据。迁移之后由旧版 brandy 创建的伙伴不会再次迁移。应用多链接一个 Go 模块（已列入 `reviewedGoModules`）。

**替代方案。** 伙伴仍存 `settings.json` 并导出文件（两个数据来源）；项目文件放 `.brandy-agent/agents`（初版曾采用，#270 改回 `.pi/agents` 以兼容 pi 生态）；重新编码整个 frontmatter（会重排版并丢失注释）；迁移未完成时 bridge 回退读取 `settings.json`（两个数据来源）。

## ADR-030 — bridge 握手失败即拒绝

**背景。** 每个 brandy 会话都在 pi 中运行内置 bridge，审批、计划模式、伙伴和标题都靠它。在 pi 1.6.0 和 1.6.1 上，`session_start` 抛错的 bridge 只产生 `extension_error`；pi 仍响应 `get_state`，于是会话在审批只初始化一半时报告就绪。应用启动时 `bridge.Ensure` 失败，`main.go` 只记日志，此后所有会话都不带 bridge 运行。两种情况窗口里都没有任何提示（#21）。

**决策。** bridge 在 `session_start` 开头检查 pi 是否提供它调用的每个 API；最后一条语句把状态 `brandy-agent:bridge` 设为 `{"missing":[]}`，缺少 API 时设为缺少的列表。`Manager.Start` 每次启动都写出 bridge，并要求在 `get_state` 响应之前收到列表为空的这一帧。否则关闭 pi，返回包含 pi 版本、bridge 版本、原因（Ensure 错误、bridge 自己的第一条 `extension_error` 或缺少的 API）以及恢复方法的错误。不回退、不重试，也不启动其他 pi。Go 消费这一帧，从不转发。不设协议版本号：Go 与 bridge 同在一个二进制中发布，pi 的版本来自探测。pi 的事件名无法在运行时检查，所以 CI 在固定的最低版本（`piinfo.Min`）和最新已测 pi 上运行真实 pi 测试，并在那里证明 bridge 的每个 `pi.on` 事件都会触发。

**后果。** 缺少 API 或让 bridge 启动失败的 pi 会以一条信息拒绝每个会话，而不是不带审批地运行。只有标题与自动授权的 AI 判断（缺少 `streamSimple` 时）和树导航（缺少 `navigateTree` 时）降级。数据目录磁盘已满或权限错误时会话被拒绝，修复后下一次启动即可成功，无需重启应用。CI 尚未测过的 pi 版本中事件改名，要等对应的 Dependabot PR 运行后才会发现（P-015）。

**备选方案。** 不带 bridge 运行并显示警告（审批无声关闭，比没有会话更糟）；交换协议或 bridge 版本（没有独立的一方可比）；按 API 部分降级（审批只有一部分比没有更糟）；用 pi 的 `.d.ts` 对 bridge 做类型检查（bridge 以 `any` 读取事件，几乎查不出问题）。

---

## ADR-031 — 从尾部分页读取会话历史

**背景。** 打开会话时从文件开头读取 JSONL，最多 128 MB，并把整条活动分支发给页面。在 2 vCPU 的开发主机上，一个 200 MB 的会话读取耗时 1.55 s、编码 0.78 s，Go 内存峰值 945 MB，发送 129 MB 的 JSON（JSC 解析 267 ms），而且仍然只显示历史的开头并附一条提示，看不到最新的消息（#22）。

**决策。** `Sessions.Read` 和 `ReadAt` 只返回活动分支最新的一页，`Sessions.ReadEarlier` 返回游标之前的一页。

- 一页最多 1,000 个条目或 2 MiB 的行，并且至少有一个条目，所以超大的叶子行也会显示。
- Go 从文件末尾按 64 KB 块反向读取，从叶子沿 `parentId` 前进，只解码包含所需 id（或 JSON 转义）的行。没有换行结尾或无法解码的最后一行仍在写入中，跳过。
- 一页不会以调用在更早一页的工具结果或审批开头：页满时向前扩展到其结果对应的调用，最多到上限的两倍。遇到用户消息即停止这一查找。
- 游标是 `{before, offset, header}`：最早已加载条目的 id、其所在行的偏移和会话头 id。`ReadEarlier` 检查会话头相同、偏移在文件内且位于行首、该行的 id 正确；否则返回 `session history changed`，页面重新读取最新一页并提示。追加写入不影响游标；重写会使其失效。
- 第一页还携带页面无法从已加载条目重建的内容。上下文构成从最近一个带提示词快照的压缩开始折叠系统行，与 pi 相同，快照取代之前的一切。`todoSnapshot` 是这一页之前最新一个设置待办列表的条目，以原始条目返回；只解码包含 `"tasks"` 或 `"todos"`（或转义）的行。页面先折叠它，再折叠自己的条目。
- 读者在首次滚动到最新消息之后到达顶部，或点击“加载更早的消息”时，页面在前面插入更早的一页。只有路径和游标仍然一致时才应用这一页。树导航之后的重新读取会拼接：新页最早的条目已经加载时，保留其之前的已加载条目和最早的游标。
- 没有索引文件。名称和第一条消息来自已缓存的摘要扫描。

**后果。** 在同一台主机上，最后 4 MB 内有一次压缩和一个待办列表的 200 MB 会话，第一页读取约 100 ms，内存峰值 18 MB，发送 2 MB（解析 4 ms，折叠 1.4 ms）。成本是这一页加上最近一次压缩和待办列表之后的字节。从未设置待办列表的会话要走到根才能确认，这里约每 MB 4.3 ms（200 MB 时 860 ms），内存不变。在对话中查找和“代理”标签页只覆盖已加载的条目，并会说明这一点，提供“加载更早的消息”操作。叶子移动到尚未写入的条目时报告为找不到，而不是未加载。

**备选方案。** 保留 128 MB 的前向读取（显示的是历史错误的一端）；条目偏移的索引旁路文件（又一个要与 pi 写入保持同步的文件，相比反向读取收益很小）；发送整条分支、只虚拟化 DOM（成本在读取、编码和解析，不在渲染）；在 Go 中计算待办（与 `extractTodos` 重复）。

## ADR-032 — 检测 OpenAI 兼容端点如何关闭思考

**背景。** 在模型选择器中选择**关闭**，并不能让自定义 OpenAI 兼容提供商停止思考（#284）。Chat Completions 没有统一的关闭开关：不同端点分别认 `reasoning_effort: "none"`、`enable_thinking: false`、`thinking: {type: "disabled"}` 或 `chat_template_kwargs.enable_thinking: false`。pi 按模型的 `compat.thinkingFormat` 发送其中一种，只对少数主机（DeepSeek、Z.ai、Together、OpenRouter、Ant Ling）自动判断格式。其他端点的格式都是 `"openai"`；此时除非 `thinkingLevelMap.off` 给出一个 `reasoning_effort` 值，pi 选**关闭**时什么都不发送，却仍然提供**关闭**选项。默认会思考的模型（托管 API、网关或 vLLM 上的 Qwen3 等）于是照样思考。pi 自带的目录为每个模型给出真实的关闭值或 `off: null` 来避免这个问题；在 brandy 中创建的提供商两者都没有。

**决定。** 用户为 `models.json` 中的 `openai-completions` 推理模型选择**关闭**，且该模型没有 `thinkingLevelMap.off`、模型和提供商都没有 `compat.thinkingFormat`、端点也不是 pi 能识别的主机时，store 先调用 `PiConfig.PrepareThinkingOff`。Go 按 ADR-028 的密钥、已存请求头、代理、TLS 和重定向规则，向模型端点发送简短的流式对话请求，读到第一段思考或回答文本就停止。它按上面的顺序尝试四种字段：先发关闭值，如果回答中没有思考，再发开启值。第一个“关闭时不思考、开启时思考”的字段写入模型条目：`compat.thinkingFormat`（`openai`、`qwen`、`deepseek` 或 `qwen-chat-template`），`openai` 另写 `supportsReasoningEffort: true` 和 `thinkingLevelMap.off: "none"`。如果模型思考了、且没有任何关闭请求得到不含思考的回答，Go 写入 `thinkingLevelMap.off: null`，pi 将其视为“无法关闭”并不再提供该选项。写入后 store 在所有已打开会话中重新加载 pi 的模型，再设置**关闭**；或给出提示并保持原级别。从未思考的模型不写入，照旧设置**关闭**。检测失败（密钥、模型名、限流、网络，或所有请求体都被拒绝）时不写入、保持原级别并显示原因。写入持有 `models.json.lock`，原地编辑（ADR-027），检测期间条目若有变化则跳过。思考文本指 `reasoning_content`、`reasoning` 或 `reasoning_text` 增量、`reasoning_details`，或以 `<think>` 开头的回答文本。

**后果。** 只要端点支持 pi 的任一种关闭开关，**关闭**就会生效；不支持时该选项消失。每个模型只检测一次，最多八个请求，每个读到第一个 token 即停止。结果是普通的 `models.json` 配置，用户可以查看和修改；删除模型的 `thinkingLevelMap.off` 和 `compat.thinkingFormat` 即可重新检测。成对检测保证端点忽略的字段不会因为模型某次恰好没思考而通过。按提示词自行决定是否思考、又忽略所有字段的模型，**关闭**的行为可能与改动前相同。pi 能识别的主机列表复制自 pi-ai 的 `detectCompat`（pi 1.6 与 1.7 相同），需要随之更新。不发送模型级 `headers`；与 ADR-028 一样拒绝 `!command` 密钥，此时检测报告问题且不写入。

**备选方案。** 默认发送 `reasoning_effort: "none"`（很多端点拒绝未知取值，会把多余的思考变成请求失败）；在 brandy 中维护主机与格式对照表（重复 pi 的知识，且覆盖不了网关和自建服务）；在提供商表单中加格式选择（要求每个用户了解自己端点的开关）；在对话中隐藏思考块（模型仍在思考并计费）。

## ADR-033 — 伙伴可以去掉 pi 的提示词段

**背景。** 伙伴的角色提示词只能追加在 pi 的系统提示词之后。模型先被告知自己是运行在 pi 里的编码助手，再收到 pi 的工具说明、准则和文档路径、`APPEND_SYSTEM.md`、各级 `AGENTS.md` 和技能列表。对非编码角色的伙伴（翻译、写作搭档），这些内容与角色提示词冲突，或者冲淡它（#287）。pi 1.6 和 1.7 用命名段拼装提示词，`context_with_system` 处理函数的返回值就是发出的请求，所以不改 pi 也能去掉段。ADR-029 只应用伙伴文件的名称、简介和正文。

**决定。** 伙伴的索引条目保存 `hide`，即 pi 段名列表：`preamble`、`tools`、`rules`、`docs`、`addendum`、`project_context` 和 `skills`。编辑器把它们显示为两组：pi 自带提示词，以及用户和项目的内容；每段一个复选框。默认不屏蔽。bridge 在 `before_agent_start` 连同角色提示词一起读取该列表，在 `context_with_system` 中从请求的每条系统消息里去掉这些段；屏蔽 `preamble` 时由角色提示词取代它。pi 持久化的内容不变，所以设置从下一次运行起生效，也可以撤销。工作目录、计划模式段和其他扩展添加的段不能屏蔽。列表放在索引而不是文件的 frontmatter 中：bridge 每次运行本来就读取索引，且不解析 YAML；索引归用户所有，项目里的文件不能关掉用户自己的 `AGENTS.md` 或 `APPEND_SYSTEM.md`。

**后果。** 工具仍向提供商声明，审批和计划模式不变；但去掉 `rules` 或 `skills` 的伙伴得不到使用准则，也不知道有哪些技能，除非它自己的提示词写明；`/skill:名称` 仍然可用。屏蔽 `preamble` 也会屏蔽个人或项目的 `SYSTEM.md`，因为它就是这一段。项目伙伴的设置不随版本控制分享，每个用户自己设置。会话文件仍记录全部段，所以上下文面板会从估算中减去被屏蔽的段。替换整条系统提示词的扩展仍然优先。段名是 pi 的：pi 的新版本给某段改名后，对应的复选框不再生效，直到 brandy 跟进；真实 pi 测试会报告这一点。

**备选方案。** 一个去掉全部内容的开关（owner 希望可以保留 `AGENTS.md` 而只去掉 pi 的开场白等组合）；frontmatter 键（随文件分享，但 bridge 需要解析 YAML、`Edit` 需要扩展，而且项目文件可以屏蔽用户的内容）；修改 `before_agent_start` 的段（pi 会持久化结果，关闭设置后无法恢复旧会话）；每个伙伴一份 `SYSTEM.md`（pi 按档案和项目读取，不按对话）。

---

## ADR-034 — 由 Go 发出语音合成请求

**背景。** 朗读回复需要文字转语音服务（#286）。pi 没有语音接口，RPC 也没有对应命令，所以请求不能由 pi 发出。页面不能持有密钥，brandy 自己也不保存凭据。语音服务有两种来源：已有的、同时提供 `/audio/speech` 的提供商（OpenAI 和各类网关）；以及独立的服务，常常就在本机，它不是 LLM 提供商，也写不进 `models.json`，因为那里的提供商必须带模型。

**决定。** `internal/piconf/speech.go` 中的 `PiConfig.Speak` 发送 `POST <base>/audio/speech`，带 `model`、`voice`、`input`、`response_format: "pcm"`，语速不为 1 时带 `speed`，并通过 mygo 通道把音频流式传给页面，页面用 Web Audio 播放。连接有两种。`models.json` 中的提供商按模型列表请求（ADR-028）的规则处理：使用已存的基础 URL、密钥、`headers` 和 `authHeader`，且只发往已存的源；`anthropic-messages` 提供商会被拒绝。独立地址在 brandy 中不带密钥：设置里只写环境变量名，请求时按 pi 的 `${NAME}` 规则读取；字面密钥、`$` 引用或 `!command` 都不是变量名，会被拒绝。不填变量时，地址必须是 `localhost` 或回环 IP。代理、TLS、重定向、错误脱敏和“不写日志”沿用 ADR-028。PCM 为 16 位小端单声道，默认 24 kHz，`Content-Type` 声明了 8 到 48 kHz 的采样率时以声明为准；每块都是完整采样。服务改以 MP3 或 WAV 应答时（按类型判断，或通用类型下以 `RIFF`、`ID3` 文件头判断），整段读取后由页面解码。限制：文字 4,096 个字符，响应头 30 秒，每次读取 15 秒（页面取走数据块期间计时暂停），PCM 十分钟，编码音频 8 MiB。关闭通道、中止调用或关闭窗口都会取消请求。`PiConfig.SpeechVoices` 请求 `GET <base>/audio/voices`，它不属于 OpenAI API：任何失败都只意味着音色需要手动输入。不含密钥的选项（服务、模型、音色、语速）存在 brandy `settings.json` 的 `speech` 中；没有这些字段的文件按关闭加载，所以不需要升级 schema 版本。

**后果。** Go 现在会把用户选定的回复文字发给用户配置的语音服务；这是模型列表和关闭思考检测（ADR-032）之外的又一种请求，仍然不是会话中的模型调用（ADR-025）。提供商密钥只在内存中为这次请求解析，不保存、不写日志、不返回。带独立密钥的远程服务需要在启动 brandy 前设置环境变量，比直接输入密钥麻烦；换来的是密钥不会多出第二个存放处。局域网内无密钥的服务会被拒绝；随便设置一个变量即可使用。页面在 PCM 到达时就排入播放，所以停止播放时，已收到的最多是服务已合成的部分。语音合成由服务计费，不计入会话的用量显示；用户指南说明了发送的内容。

**备选方案。** 用 mygo 的 `audio` 包在 Go 中播放（不用应付自动播放策略，但播放状态、暂停和按消息的缓存要跨 IPC，MP3 还要新增依赖）；由页面直接请求（页面会持有密钥，并遇到 CORS）；用自定义协议把音频交给 `<audio>` 元素（WebView2 在自定义协议的响应完成前不向页面交付任何内容，服务还在合成时就无法播放）；通过 `mygo.Secrets` 把语音密钥存入系统钥匙串（为一个可选密钥引入第二处凭据存储，以及它的解锁提示和失败情形）；把语音提供商写进 `models.json`（pi 要求那里有模型，还会把它列进模型选择器）。

---

## ADR-035 — 对话中的上下文超限与压缩结果

**背景。** 上下文超限后，对话看起来卡住了（#302）。对于能识别的超限，pi 会自己恢复：用 `context_edit` 条目把失败的回答移出模型上下文，以 `compaction_start.reason` 为 "overflow" 进行压缩，然后重试一次；再次超限时以 `compaction_end.errorMessage` 结束。页面只在新的运行开始时清除错误横幅，所以压缩成功后旧错误仍在；手动压缩从不刷新上下文用量（pi 在手动压缩后不发 `agent_settled`）；横幅上唯一的按钮会关闭会话。pi 用 `pi-ai` 中按服务商区分的规则判断是否超限；改写了服务商报错的网关不会被识别。

**决定。** 页面记录横幅错误的来源（`errorSource`）：失败的回答、pi 未能恢复的超限，或失败的压缩。页面只从 pi 的结构化字段 `compaction_start.reason` 和 `compaction_end.reason` 得知错误是超限，不复制 pi 的规则。压缩成功会清除这几类来源的错误，并把上下文用量标为未知，直到 pi 报告新值。对这几类错误，横幅提供“压缩上下文”（pi 表示没有可压缩内容时除外）和“关闭提示”；启动 pi、bridge 或扩展的错误仍提供“关闭”。pi 的压缩消息映射为说明下一步做法的文案，未知消息原样显示。`sessions.Read` 把 `context_edit` 条目连同目标和原始 replacement 一起传给页面；页面按已加载分支上最新的编辑标记每个目标，并折叠被 pi 移出的失败回答。运行期间，编辑的目标在页面中仍是 live id，所以页面在 pi 结束运行后重新读取最新一页；如果读取期间历史有变化，就放弃这次结果，在下一次运行结束后再读。pi 拒绝的手动压缩（`pi compact: …`）由 pi 的 `compaction_end` 报告，所以不再弹 toast；超过 Go 中 `Manager.Compact` 期限的压缩弹出 toast，说明 pi 可能仍会完成。

**后果。** pi 能识别的超限显示为一行带原因的压缩状态；重试也失败时，显示一条可操作的横幅。pi 不能识别的超限仍和普通失败回答一样，所以横幅对每个失败回答都提供“压缩上下文”，对压缩无法解决的错误会多花一次模型调用。这些标记是通用的，以后通过 `context_edit` 删除消息（#300）时也会这样显示。在流式输出前就被拒绝的失败回答没有内容，仍然不在对话中占一行。横幅没有“压缩并重试”：pi 在自己的超限压缩后已经重试一次，它的 RPC 也没有继续当前轮次的命令；由客户端重试只能再次发送提示词，会在上下文中留下第二份用户消息。压缩后，由用户发送下一条消息。

**备选方案。** 把 pi 的超限规则复制到页面（两份列表会逐渐不一致，pi 漏掉的页面也会漏掉）；压缩后重发上一条提示词（用户消息重复）；保留错误直到下一次运行（即本问题）；保留 live id，再通过 `get_entries` 解析编辑目标（每次编辑都要读取会话的全部条目）。

## ADR-036 — 在显示端平滑流式文本

**背景。** 有些提供商每隔几百毫秒才发一大块回复，这一块会一下子全部出现（#301）。#301 之前，Go 合并器发出的每批增量（最多每 16 ms 一批）还会让整个 App 重新渲染；Markdown 块通过 `useDeferredValue` 取文本：单次渲染接近一帧时，每个新增量都会让延后渲染重新开始，文字先停住，再跳出一大段。

**决定。** App 读取不含流式消息的会话外壳（`store/session-shell.ts`）；只有 `ActiveTranscript` 及其下的转录区读取 `live`，变更面板只读取其中的工具调用。文本块是回复正在流式输出的尾部时，`Markdown` 显示它的前缀，由逐帧循环推进（`lib/stream-reveal.ts`）：速度取约 400 ms 内测得的到达速度的 1.2 倍，与把积压量摊到 250 ms 内的速度，两者中较快者；因此一块内容以 250 ms 为时间常数消化，落后时间没有硬上限。这次渲染每帧同步进行一次，不延后。文本块一旦不再是流式尾部，立即显示全文；开启 `prefers-reduced-motion` 时也立即显示。store、对话内查找、复制和朗读使用已到达的文本，而不是显示出的前缀。跟随最新输出时每帧平滑滚动一次（`lib/transcript-viewport.ts`）。

**后果。** 对成块发送的提供商，显示的文本落后已到达的文本几百毫秒：以 60 fps 模拟 `stepReveal`，每 300 ms 到达 150 或 1,200 字符时，最早未显示的字符最多等待 0.33 s；一次到达 2,000–5,000 字符时为 0.53–0.55 s。稳定的流在测得速度后只落后一两帧。长回复的 Markdown 每帧最多渲染一次且不会被打断，所以渲染变慢时降低的是帧率，文字不会停住。App 外壳不再随每批增量渲染，所以它在渲染时计算的值（例如侧边栏的相对时间）在下一次其他变化时才刷新，流式输出期间不刷新。Streamdown 2.8 已经增量解析已完成的块（40k 字符时追加一次 0.6 ms，从头解析 10 ms，见 `testing.md`），所以应用不再另加块缓存。每帧渲染让每次 DOM 更新的开销显现出来：代码块工具栏的 CSS 改为依据 Streamdown 的元素顺序，不再使用 `:has()`（P-109）。

**备选方案。** Streamdown 的 `animated` 选项（逐词淡入，延迟错开并受 `maxBacklogMs` 限制；它给每个词包一层 span，仍然每批增量渲染一次，并加入设计系统只留给光标的淡入动画）；按动画帧合并增量后再写入 store（保留了分块边界，成块的提供商仍会跳动）；在平滑显示之外保留 `useDeferredValue`（平滑显示自己的更新每帧都会让它重新开始）。

## ADR-037 — 先由 bridge、再由 pi 的 context_edit 删除消息

**背景。** 用户希望删除一条用户消息或回复，让模型不再看到它（#300）。pi 用 `context_edit` 条目（`replacement: null`）表达这一点，pi 的投影、压缩和分支摘要都会遵守它；但 pi 1.6 到 1.8 没有随时追加这种条目的入口：扩展上下文的 `sessionManager` 只读，RPC 也没有对应命令。扩展只能在 `turn_end` 和 `agent_before_settle` 这两个边界返回 `context_edit` 草稿。brandy 从不写会话文件（ADR-005）。缺少调用的工具结果、或缺少结果的工具调用会让下一次请求失败；pi 去掉失败的回答时也因此连同它的全部工具结果一起去掉。

**决定。** bridge 命令 `/brandy-agent-delete delete <entryId>`（Go：`Agent.DeleteMessages`）只在 pi 空闲时用 `pi.appendEntry` 记一条 bridge 自定义条目 `brandy-agent-delete` `{ ids }`。删除范围由 bridge 按分支计算：用户消息带走整轮（直到下一条用户消息、`!` 命令或分支摘要之前的所有模型可见条目），助手消息带走其后、下一条用户或助手消息之前与其调用匹配的工具结果。用户消息的整轮中每条回复都按同样方式带走自己的结果，所以某条回复的两个结果之间夹着 `!` 命令时，命令之后的结果也随调用一起删除。服务商会在不同轮次中复用调用 id（本地 OpenAI 兼容服务的 `call_0`；Gemini 的 id 只在单条消息内唯一），所以别处同 id 的结果属于另一次调用，予以保留。不能只删用户消息而保留回复：没有问题的回复会误导模型，这一轮也不再以用户消息开头。只有仍在 pi 当前投影中的条目可以删除；已被压缩进摘要的消息不能删除，页面会禁用「删除」并说明原因。

在 pi 拥有自己的编辑之前，由 bridge 执行待生效的删除：`context` 从每次请求中去掉被删消息，`session_before_compact` 从 pi 要摘要的消息中去掉它们，`session_before_tree` 从分支摘要的条目中去掉它们（后两者原地修改事件 preparation 中的数组，pi 在处理器返回后读取）。在下一个 `turn_end`（没有轮次的运行则在 `agent_before_settle`），bridge 为每个待生效条目返回一个 `context_edit` 草稿；此后由 pi 自己的投影排除它们。

请求中的消息是 pi agent 状态的副本，而 agent 状态由会话投影重建，消息不带条目 id。bridge 通过 `ctx.sessionManager.buildSessionProjection()` 把消息对应到条目：用户、助手和工具结果消息由角色、时间戳和调用 id 识别（pi 只在创建时盖一次时间戳并保存该对象）；自定义消息在投影时会得到新的时间戳，改用类型、内容和 details 识别。请求中某个键的第 n 条消息对应投影中该键的第 n 条消息。如果另一个扩展改变了某个被删条目与保留条目共用的键的数量，bridge 去掉所有带该键的消息并提示一次：被删消息绝不会发出。随后去掉调用已随被删消息去掉的工具结果。

撤销是 `/brandy-agent-delete restore <entryId>…`（`Agent.RestoreMessages`），记一条 `{ restore }`，整条取消删除记录。只有删除仍待生效时可以撤销：它的条目没有 pi 自己的编辑、之后没有压缩、条目仍在投影中。pi 生效后再恢复需要一条带原内容的 `context_edit`，会把该行标成「上下文中已修改」，而且也只能在下一个边界写入；因此页面说明，发送下一条消息后删除即不可撤销。删除记录和 pi 的编辑一样只属于所在分支，并且位于删除那一刻的 leaf：在会话树中导航到、或从任何早于该记录的条目分叉，消息都会重新显示并重新发给模型，即使该条目在被删消息之后（删除第 2 轮后从第 4 轮分叉：第 2 轮会回来）。页面不对此给出警告，用户指南中有说明。`sessions.Read` 像其他自定义条目一样传递这些记录；页面把每条删除记录的行折叠成一行「已删除 N 条消息」，展开后显示这些行，待生效时提供「撤销」。相邻的删除仍是各自的行；「撤销」只发送该记录的一个条目 id，所以很长的轮次也不会超过 Go 的 512 个 id 上限。AI 检查、标题和计划批准读取分支时排除已移出的条目。

**后果。** 被删消息仍保留在会话文件中，所以删除不释放磁盘空间，用量统计也保留其 token。下一次请求不再匹配已缓存的提示词前缀。从删除到下一个轮次结束之间，pi 自己对分支的读取（如 `export_html` 或其他扩展的模型调用）仍能看到这些消息；压缩和树摘要的过滤依赖 pi 在 `session_before_*` 之后读取 preparation 数组，`TestDeleteMessagesRealPi` 针对固定的 pi 版本检查这一点，并检查请求过滤、配对、pi 的原生编辑、撤销和分支范围。被删消息读写过的文件仍可能出现在压缩的文件列表中。bridge 需要 `ctx.sessionManager.buildSessionProjection` 和 `ctx.isIdle`（ADR-030）。

**备选方案。** 改写 JSONL（ADR-005）；用会话树导航只回退到分支点（删不掉中间的单条消息）；只由 bridge 记录删除（pi 的压缩和摘要不会遵守，其他读取者都得复制 bridge 的规则）；允许只删用户消息（留下没有问题的连续回复）；等待上游提供随时追加 `context_edit` 的接口（pi 1.8 仍没有）。

## ADR-038 — 按上下文窗口比例压缩，在运行结束后进行

**已被 [ADR-046](#adr-046--压缩阈值改为-pi-按模型的-reservetokens) 取代**（#331）。

**背景。** pi 在上下文超过 `contextWindow - reserveTokens`（`compaction.reserveTokens`，默认 16,384）时自行压缩：128k 的模型在 87.5%，1M 的模型在 98.4%。用户希望按模型窗口的比例更早压缩（#303）。pi 的设置只有绝对的保留量，全局一份，或在 `compaction.modelOverrides` 中按 `provider/model` 设置；扩展可以读取设置（`pi.getSettings()` 返回副本），但不能修改，也没有决定 pi 是否压缩的钩子。唯一的手段是 `ctx.compact()`，它走 pi 的手动压缩：先调用 `abort()`，会取消进行中的运行，并以 `compaction_start.reason` "manual" 报告。PiS 在 `turn_end` 和 `tool_execution_end` 中调用它，在 pi 1.6 到 1.8 上这会取消它本想帮助的运行。手动压缩期间 pi 拒绝新的提示（"Cannot submit a prompt while compaction is in progress"）；它自己的阈值压缩在运行内进行，期间收到的提示会排队。

**决定。** 设置 `settings.CompactAt` 是占模型上下文窗口的百分比：0（默认）表示交给 pi 自己的上限；否则为 50 到 95，在「设置 → 会话」中从 50、60、70、80、90 中选择。缺少该键时按 0 读取，所以 schema 版本不变。`Manager.Start` 以 `BRANDY_AGENT_COMPACT_AT` 传入，因此只对之后启动的会话生效。bridge 只在 `aborted: false` 的 `agent_settled` 之后检查，此时 pi 自己的运行后检查已经完成。它在下一个宏任务（`setImmediate`）中决定，这时 pi 已经发完该事件，并启动了事件期间推迟的工作；此时还要求 `ctx.isIdle()` 且没有待发送的消息。当 `ctx.getContextUsage().percent` 达到或超过阈值时调用 `ctx.compact()`，以下情况除外：pi 的 `compaction.enabled` 为 false（「自动压缩」开关同时关闭两个上限）；本次运行中（自其 `before_agent_start` 起，pi 在提示前的检查之后才发出它）已收到 pi 的 `session_before_compact`（pi 已经压缩或尝试过）；最后一条回复失败或被中止；大小未知（`percent` 为 null，例如刚压缩完）；分支以压缩条目结尾（"Already compacted"）；或者 pi 的 `prepareCompaction` 找不到可摘要的内容（"Nothing to compact"）。最后一条由 bridge 重复 pi 的切分点计算（`hasSomethingToCompact`）：从最新消息往前累加 pi 的估算值（每 4 个字符 1 个 token），直到保留的消息达到 `keepRecentTokens`（模型覆盖值、普通值、默认 20,000），再移到下一条用户或助手消息；只有切分点之前有位于最新摘要之后的消息，或切分点拆开了一个轮次时才压缩。因此第一条消息本身大于 `keepRecentTokens` 时，即使上下文超过阈值也不会开始压缩。不进入上下文的命令输出（`!!`）按 pi 1.8 的方式计为 0；pi 1.6 会计入。少计会让往前累加更晚达到 `keepRecentTokens`、切分点更靠前，所以在 pi 1.6 上 bridge 只可能跳过 pi 会执行的压缩，不会开始 pi 拒绝的压缩。检查在 pi 的处理器隔离之外运行，在 RPC 模式下抛出的异常会让 pi 退出，所以检查抛出时 bridge 清除状态并显示错误通知。调用不等待结果。调用前 bridge 把状态 `brandy-agent:compaction` 设为阈值，压缩结束后清除；页面把该状态下 reason 为 "manual" 的 `compaction_start` 标为 "threshold"，并且不在扩展状态栏显示该状态。阈值压缩失败或被停止时，与其他压缩错误一样显示出来，bridge 要等出现更新的压缩条目后才会再次尝试。手动路径的压缩（pi 的 reason 为 "manual"）进行期间，页面的 `send` 等到 `compaction_end` 再发送，与 pi 在自己的压缩期间投递排队消息的方式一致。

**后果。** 在两次运行之间，上下文一旦达到阈值就会缩减为 pi 的摘要加上 `keepRecentTokens`；在一次很长的运行内部只适用 pi 自己的上限，pi 在轮次之间处理它，不会取消任何东西。同一次运行不会出现第二次压缩，因为 pi 自己的压缩先进行，并使大小变为未知。两次运行之间的压缩（用户的，或 pi 在提示前的检查）不计入之后的运行。在事件之后再决定，意味着其他扩展在 `agent_settled` 中发送的提示或会触发运行的消息（pi 推迟到事件结束才处理）在检查时已经开始运行，bridge 因此跳过；若在事件中决定，pi 会丢掉这条提示（被拒绝且不回复），或让这条消息的运行与压缩同时进行，因为 pi 推迟执行的 `sendMessage` 不检查压缩。检查之前到达的 RPC 提示同理。检查之后到达的提示会被 pi 拒绝，页面像压缩期间发送的提示一样暂缓它。仍有一种情况：检查时仍在准备中的提示（其他扩展的异步 `input` 处理器，或需要 I/O 的认证检查）对 bridge 不可见（`ctx.isIdle()` 仍为 true），pi 随后会让它的运行与压缩同时进行；brandy 没有注册这类处理器。每次压缩都是一次用户没有发起的模型请求；该设置默认关闭，说明文字也写明了这一点。压缩行对 pi 的上限和 brandy 的阈值都显示「上下文达到压缩阈值」。用户在回复后立刻发送的消息会暂缓到压缩结束：输入框显示「压缩结束后发送 · Esc 取消」并变为只读，因此发出的就是用户看到的内容；按 Esc 或取消按钮会把消息留在输入框中不发送。提示在压缩刚开始后才到达 pi 时，页面识别 pi 的拒绝，同样暂缓这条提示。pi 的应答和它的压缩事件到达页面的先后不固定，所以页面统计它已看到结束的压缩（`blocksEnded`），把被拒绝的提示暂缓到发送之后又有一次结束：开始事件晚到的那次压缩结束时；若一次瞬间失败的压缩已经结束，则立即重发。再次被拒绝会再次暂缓，所以每次重发都跟在一次压缩结束之后，不会循环。pi 在会话树导航期间也拒绝提示，且不发送事件；页面在自己发起的导航进行期间暂缓消息（`navigating`），并以同样方式计入导航结束。两者都解释不了的拒绝（例如其他扩展发起的导航）保持暂缓，直到按 Esc。消息暂缓期间不能添加附件：输入框拒绝粘贴、拖入或选择文件并给出提示，因为发出的就是显示的那条消息。单条回复本身就超过阈值时，仍要等到 pi 的上限。`TestThresholdCompactionRealPi` 针对 pi 1.6.0 和 1.8.0 检查：压缩在运行的最后一条回复之后开始，运行没有被中止；只压缩一次；pi 自己压缩后不再追加；唯一的提示超过 `keepRecentTokens` 时不开始压缩；压缩进行时 pi 拒绝新的提示。bridge 需要 `pi.getSettings`、`ctx.getContextUsage`、`ctx.compact` 和 `ctx.hasPendingMessages`（ADR-030）。

**备选方案。** 在 brandy 的设置中提供 `compaction.reserveTokens` 并写入 pi 的 `settings.json`（不会重复压缩，运行中也安全，但绝对的保留量只适合一种窗口大小；按比例需要为每个模型写一条 `modelOverrides`，新模型没有）。像 PiS 那样在 `turn_end` 或 `tool_execution_end` 调用 `ctx.compact()`（会取消运行）。在 `agent_settled` 中等待压缩（pi 会推迟在该事件期间到达的提示，之后失败时不再回复，Go 只能等到超时）。在 `agent_settled` 中同步决定（压缩在 pi 读取下一条 RPC 命令之前开始，但事件期间推迟的提示或消息会丢失，或与压缩同时运行）。只把最新摘要之后的 token 数与 `keepRecentTokens` 比较（更简单，但当 pi 的切分点落在摘要后的第一条消息上时 pi 会拒绝，用户会看到 "Nothing to compact"）。手动路径压缩期间禁止发送（用户要在压缩后再发一次）。

## ADR-039 — 只运行一个应用实例；页面重新加载时停止该页面的会话

**背景。** 每个打开的会话都是一个由 Go 的 agent manager 持有的 pi 进程，而 pi 允许两个进程写同一个会话文件（P-008）。此前没有任何机制阻止第二个应用实例：在 Windows 或 Linux 上重复启动，或在 macOS 上直接再次运行可执行文件，都会在同一个档案上运行第二个 manager，可能恢复同一个文件。页面重新加载（「视图 → 重新载入」、错误界面的「重新载入窗口」）启动的新页面不知道任何正在运行的会话。它只重新打开上次选中的已保存会话；其他会话在看不见的地方继续运行、消耗 token、持有审批请求，并计入退出提示。让新页面重新接上运行中的会话需要每个会话的快照、序号以及发现缺口后的重新同步（#20）；项目决定不做这套设计。

**决定。** `main.go` 在 `SetName` 之后、接触档案之前调用 mygo 的 `RequestSingleInstanceLock`。之后的启动把命令行交给正在运行的实例后退出；启动本身、正在运行的实例的 `OnSecondInstance`，以及没有可见窗口时点击 Dock（`OnActivate`）都走同一个步骤显示唯一的窗口：恢复并显示它，窗口仍在加载时等待它自己显示，没有窗口时才打开。因此启动期间的第二次启动不会打开第二个窗口，最小化的窗口会被恢复，而不是再开一个。mygo 按应用标识和名称区分这把锁，因此 `mygo dev` 构建（`<identifier>.dev`）和 `go run` 构建持有的锁与打包应用不同。主窗口统计页面提交的文档（`Page.OnDidNavigate`）；首次之后的每次提交都调用 `agent.CloseAll`。它立即把所有已登记的会话移出会话表，并像 Close 一样在后台关闭进程（先关 stdin，宽限期后再 kill，P-007）；manager 仍可启动新会话。「视图 → 重新载入」保留在菜单中。

**后果。** 重新加载会停止用户发起的运行：进行中的回复结束，待处理的审批消失。已保存的会话仍在磁盘上，可以恢复；重新加载后的页面重新打开上次选中的会话，这次启动会等待该文件的旧写入进程退出（`CloseAll` 把它记为正在关闭）。顺序不需要握手就能保证：mygo 在主线程上提交导航，先取消旧页面的调用，再触发 `OnDidNavigate`，新页面的所有调用都在此之后才收到。旧页面留下的 `Start` 要么已经登记了会话（由 `CloseAll` 关闭），要么因 context 已取消而被拒绝。页面内的导航（`history.pushState`、片段）和 Vite 的热模块替换不提交新文档，不停止任何会话；开发环境中 Vite 的整页重新加载会停止。网页内容进程崩溃后重新加载也算一次重新加载。所有会话都属于唯一的主窗口；增加第二个窗口需要各自记账。不同应用标识的实例之间仍可能出现两个写入者，例如与已安装应用同时运行的 `bun run dev`，它们共用 `~/.brandy-agent/`。

**备选方案。** 重新加载后用快照和序号重新接上运行中的会话（#20；比当前要解决的问题大得多）。移除「视图 → 重新载入」（错误界面仍需重新加载，开发者也在用）。在会话文件旁写 lease 文件（也能覆盖开发构建；崩溃后需要处理过期的 lease）。在 `OnDOMReady` 时关闭（后退或前进显示缓存页面时也会触发，而该页面保留着状态）。页面启动时通过 IPC 调用关闭（会向渲染进程暴露一个关闭全部会话的方法，而且页面自己的启动可能已经在进行）。

## ADR-040 — 先由 bridge 精简较早的轮次，再交给 pi 的 context_edit

**背景。** 长对话里较早的工具输出、图片和思考内容会占满上下文，而压缩要调用模型，把 `keepRecentTokens` 之前的内容全部改写成摘要（#303）。PiS 的 `/pis-shake` 在 `pi.on("context")` 中把旧的工具输出换成占位文字，并去掉图片和思考，但选择只存在内存里（重启后又发送完整消息），固定保留最后四条请求消息，也没有界面。pi 的 `context_edit` 带 `replacement` 时只替换条目的内容，pi 的投影、压缩、分支摘要以及 brandy 的「上下文中已修改」标记（ADR-035）都会遵循它；与删除（ADR-037）一样，pi 1.6 到 1.8 只接受从 `turn_end` 或 `agent_before_settle` 返回的草稿。服务商要求每个工具调用都有对应结果；有些服务商（Anthropic、思考模式下的 DeepSeek、OpenAI 的 reasoning 条目）需要进行中那一轮助手消息的思考内容或其签名，较早的轮次则不需要。

**决定。** 精简只在用户要求时、pi 空闲时进行：bridge 命令 `/brandy-agent-slim <keep>`（Go：`Agent.SlimContext`，`keep` 为 1 到 100）精简最近 `keep` 轮之前的所有轮次，一轮从 pi 投影中的一条用户消息开始。对每个 `context_edit` 接受、且投影为一条消息的条目，`slimContent` 把 1,000 个字符及以上的工具输出（连同其中的图片）换成一段文字占位，写明大小并说明可以再次运行该工具；把其他图片换成文字占位；只在服务商接受不带思考内容的较早轮次时，去掉助手消息的思考块。这是一份按 pi-ai 1.6 和 1.8 核对过的 pi API 允许清单；由于 pi 持有精简后就无法撤销，清单从严。`google-generative-ai`、`google-vertex` 和 `mistral-conversations` 会单独发送文字和工具调用（Gemini 的 thought signature 位于这些部分上，会保留）。`anthropic-messages` 和 `bedrock-converse-stream` 对 Claude 也是如此，Claude 的判断依据是存储的模型 id 开头或服务商前缀之后有 `claude-` 段（`anthropic.claude-…`、`us.anthropic.claude-…`、`anthropic/claude-…`）；这两个 API 也承载 DeepSeek、MiniMax 和 Qwen（Fireworks、Vercel 网关、Bedrock），所以其他模型，包括缺少 id 或使用推理配置文件 ARN 的情况，都按 chat completions 的规则处理。在 `openai-completions` 上，只有不带工具调用的消息会去掉思考：pi 把思考作为 `reasoning_content` 或 `reasoning_details` 回放，DeepSeek、Moonshot、小米 MiMo 等服务会拒绝缺少它的、带工具调用的助手消息，而 pi 只能自动识别 DeepSeek。其他 API 都保留思考：OpenAI Responses API（`openai-responses`、`azure-openai-responses`、`openai-codex-responses`）和 `pi-messages`（提供 GPT 模型的 Radius 网关）把它作为 reasoning 条目回放，缺少配对的 reasoning 条目时 OpenAI 会拒绝对应的消息或函数调用；未知的 API 也可能如此。已编辑隐藏的思考（不透明的数据，例如来自 Bedrock 上的 OpenAI 模型）保留；去掉思考后若消息中不再有 pi-ai 会发送的块（非空白文字、工具调用或上述已编辑隐藏的思考），思考也保留，因为 pi-ai 会丢掉这条空消息，导致两条用户消息相邻。数量统计以及预览只计入真正去掉的思考。它从不删除消息或工具调用，所以配对保持有效；也从不改动用户文字、助手文字以及工具调用的 id、参数和签名。bridge 用 `pi.appendEntry` 把被精简的条目和数量记为自定义条目 `brandy-agent-slim` `{ ids, keep, tools, images, thinking, tokens }`。

在 pi 持有自己的编辑之前，bridge 用 ADR-037 的机制自行生效：`context` 精简对应的请求消息（先去掉待生效的删除，再与去掉它们后的投影匹配；对应条目不明确的消息保持完整，因为精简只是节省空间），`session_before_compact` 精简 pi 要总结的消息，`session_before_tree` 精简分支摘要读取的条目副本。在下一个 `turn_end` 或 `agent_before_settle`，它为每个被精简的条目返回一条 `context_edit` 草稿，替换内容是精简后的投影内容；只要记录之后还没有针对该条目的 `context_edit`，它就算待生效。同一条目上待生效的删除优先。

页面从 bridge 得知精简会去掉什么：bridge 在会话开始、每次运行、压缩、会话树跳转、删除和精简之后发布 `brandy-agent:slim` `{ turns: [[age, tools, images, thinking, tokens], ...] }`，age 0 是最新一轮。「精简上下文」对话框把 age 不小于所选 `keep`（1、2、3、5 或 10；默认 2，这样针对最近一次交流的追问仍能找到它所指的输出）的轮次相加，没有可改动的内容或 pi 忙碌时禁用「精简」。记录在会话区显示为一行「上下文已精简」。

**后果。** 精简在下一轮之前重启（记录在分支上）和之后重启（pi 自己的编辑）都会保留，压缩和分支摘要读到的是精简后的内容，pi 持有编辑后，被修改的行带「上下文中已修改」标记。`TestSlimContextRealPi` 在 pi 1.6.0 和 1.10.0 上检查：下一次请求带占位文字、不再带旧的最终回复的推理内容、仍带旧的工具调用的推理内容，最新一轮和工具配对保持不变；随后 pi 为每个被精简的条目持有一条带内容的编辑；两种重启都保留精简；压缩摘要读到的是精简后的消息。与删除一样，精简只属于当前分支，位于操作时的叶子处；分叉或跳到更早的条目会重新发送完整消息。没有撤销：待生效的精简本可以像删除一样取消，但提交之后撤销需要再写一条内容编辑，而原始内容一直留在界面和文件中。下一次请求不再命中缓存的提示前缀；在 OpenAI Responses API 上，从 GPT-6.2 起，OpenAI 还会扣下回放的、位于被改动输入之后的推理内容（`prefix_mismatch`），所以模型除了失去缓存，也失去这些推理。上下文百分比要到下一次回复才变化，因为 pi 的用量来自服务商。扩展在没有用户消息的情况下启动的运行算作前一轮，因此会保留更多；运行中发送的引导消息会开始新的一轮，因此该次运行保留得少一些（配对仍然有效，因为不会删除任何消息或调用）。`!` 命令的输出不精简：`context_edit` 不接受 `bashExecution` 条目。token 数用 pi 的估算（四个字符一个 token，一张图片按 1,200 计）。bridge 没有用到它原本不需要的 pi API；pi 1.6 和 1.10 接受带替换内容的 `context_edit` 草稿，真实 pi 测试会检查这一点。

**备选方案。** 像 PiS 那样只在请求时过滤（除非 brandy 保存状态，否则重启后丢失；压缩、分支摘要、其他扩展和界面标记也看不到）；永远只保留 bridge 记录、不写原生编辑（每个读取方都要实现 bridge 的规则）；按阈值自动精简（不在本次范围内，而且悄悄改变模型看到的内容比压缩更难解释）；固定保留若干条请求消息（会把一轮切成两半，还可能去掉进行中那一轮的思考）；连短输出一起替换（占位文字和短输出差不多长，还丢了内容）。

## ADR-041 — 菜单、快捷键和命令面板共用一张命令表

**背景。** 一个命令原本分散在四处：`menu.go` 中的原生菜单项、页面 `runMenu` switch 中的一个分支、`app/shortcuts.ts` 中的窗口快捷键，以及 `App.tsx` 中手写的命令面板行（有自己的 id、标签和一份快捷键提示）。守卫也是分开的：「在对话中查找」和回复跳转在各自的回调里检查模态对话框，新增的入口必须知道要调用这些回调而不是直接调 setter（#25）。

**决定。** `frontend/src/app/commands.ts` 保存命令表 `commands`。每一项写明：命令 id（菜单项即 `menu.go` 中 `emit` 的名称）、作为 `t()` 键的页面标签、快捷键、是否只有原生菜单监听该按键（`windowKey: false`，即「关闭会话」的 `Mod+W`）、原生菜单的子菜单和英文标签、命令面板行（分组、图标、与标签不同时的行标签、说明、`afterClose`，以及按是否支持登录和是否为预览页判断的 `visible`）、是否被模态对话框阻止，以及 `run`。`run` 只调用 App 提供的 `CommandContext`（打开对话框、新建对话、切换面板等）。原生菜单、窗口按键和命令面板都经过 `runCommand`，它施加模态守卫，并报告表中没有的 id。命令面板行、面板提示、窗口快捷键和顶栏的 `⌘K` 提示都由这张表生成。`menu.go` 仍然手写：分隔线、角色项和「帮助」菜单的布局归 Go；`app/commands.test.ts` 读取 `menu.go`，其中 emit 项的 id、子菜单、英文标签或快捷键与表不一致，或 `menuZh` 与页面对该命令标签的中文不一致时失败。

**后果。** 新增命令只需在表中加一项；菜单命令再在 `menu.go` 加一行、在 `menuZh` 加一条，测试会指出缺了什么。表测试还检查：每个命令至少能从一个入口到达；在 macOS、Windows 和 Linux 上没有两个快捷键匹配同一次按键；每个标签和分组都有翻译；以及各环境下命令面板行的顺序。`menu_test.go` 仍单独检查 Go 菜单（两种语言、角色项、快捷键清单），所以只跑 Go 测试能发现菜单本身的错误，但发现不了与命令表的偏差；完整门禁两者都跑。

**备选方案。** 由命令表生成 `menu.go` 的菜单项（为一个文件增加构建步骤和新鲜度检查，而角色项和分隔线仍归 Go）；用 Go 嵌入、页面导入的 JSON 表（面板图标和 `run` 无法放进 JSON，页面仍要第二张表）；保留几份列表并加更多交叉检查（每个新命令仍要改四处）。

## ADR-042 — 在更改面板中按代码块暂存，并提交暂存区

**背景。** #303 要求在更改面板中暂存、提交和审查；本决定涵盖暂存和提交。此前 brandy 写入 Git 的只有「还原」和工作树命令，并且所有命令都关闭钩子和 `core.fsmonitor`（ADR-021）。按代码块暂存要把补丁应用到暂存区；提交比任何读取都能运行更多来自仓库和用户配置的程序：`pre-commit`、`prepare-commit-msg`、`commit-msg`、`post-commit` 钩子，签名程序（`gpg.program`、`gpg.ssh.program`、`gpg.x509.program`，仓库自己的配置就能指定），以及后台自动运行的 `gc` 或 `maintenance`。PiS 按代码块暂存时直接应用页面发来的补丁文本，页面因此可以把任意补丁写进暂存区或工作区；它提交选中的文件时使用临时索引文件。

**决定。** 暂存和提交与其他 Git 命令一样，经由 `internal/gitx/run.go`、只在受信项目中、带着 ADR-021 的加固运行。

- **代码块用 id 指明，而不是由页面发送。** `Git.Hunks` 返回一个已更改路径的未暂存（暂存区到工作区）和已暂存（`HEAD` 到暂存区）代码块，读取时使用固定的 diff 参数，覆盖 `diff.noprefix`、`diff.mnemonicPrefix`、`color.*`、`diff.context`、`diff.interHunkContext`、`diff.renames` 和 `diff.submodule`。每个代码块的 id 是一个 SHA-256，涵盖所属一侧、带两个完整 blob id 的文件 diff 头（`--full-index`）以及代码块文本。`StageHunks`、`UnstageHunks` 和 `DiscardHunks` 接收路径和 id，重新读取同一份 diff；只要有一个 id 不在其中，整个调用就作为过期被拒绝。因此文件在显示之后发生任何变化（无论来自 pi 还是其他人），都会被拒绝，而不会应用用户没看到的内容。补丁由 git 的输出重新拼出（所选代码块按文件顺序排列；补丁不应用于的那一侧的行号按略去的代码块平移；去掉文件权限行），通过标准输入交给 `git apply --whitespace=nowarn --no-ignore-whitespace`：暂存用 `--cached`，取消暂存用 `--cached --reverse`，在工作区丢弃用 `--reverse`。`git apply` 是原子的，并拒绝仓库外或符号链接之后的路径。页面从不提供补丁文本。
- **哪些只能整体处理。** 一侧属于以下情况时，只提供整个文件的操作并说明原因：未跟踪、有冲突（任一未合并条目）、二进制、新建或删除的文件（包括 `git add -N`）、已暂存的重命名或复制、子模块、符号链接、超过 2 MiB，或解析器不认识的其他内容。`StageFile` 对一个状态条目（包括 `dir/` 这样的未跟踪文件夹条目）运行 `git add -- <path>`；`UnstageFile` 运行 `git reset -q -- <path> [<old path>]`，它在第一次提交之前同样可用，并同时取消暂存重命名的两个路径。两者都拒绝有冲突的条目：冲突请在 brandy 之外解决。按代码块暂存时不包含权限变化，并会提示；暂存整个文件才包含它。CRLF 内容和 `\ No newline at end of file` 保持 git 输出的原样。
- **丢弃需要确认，且不可撤销。** 丢弃代码块只改动工作区，不改动暂存区；对话框会像「还原」一样先给出危险确认。brandy 不保留副本。
- **提交记录暂存区的现状。** `Git.Commit(workspace, message)` 要求提交信息非空白、不超过 64 KiB 且不含 NUL；没有暂存内容、有未合并条目，或正处于合并、变基、拣选或还原提交过程中时拒绝（完成这些操作不在本次范围内）。它运行 `git -c commit.gpgSign=false -c gc.auto=0 -c maintenance.auto=false commit --no-verify --no-gpg-sign --quiet --cleanup=whitespace -F -`，提交信息从标准输入传入，因此 `#` 开头的行会保留。作者和提交者是用户的 Git 身份；brandy 不添加任何尾注。缺少身份时直接说明。
- **不运行钩子。** `core.hooksPath` 仍是空设备，并传入 `--no-verify`：得到的提交与 `git commit --no-verify` 相同。钩子是仓库或 husky 之类工具安装的程序；ADR-021 在信任后只允许过滤器运行，因为关闭它们会破坏 LFS；而钩子会带来没有时间上限的任意程序（brandy 自己的 pre-commit 要运行好几分钟的完整检查，远超 8 秒限制），其输出面板也无法显示。提交框会注明不运行钩子。
- **不签名；配置了签名就拒绝。** 签名会运行仓库配置可以指定的程序，还可能等待输入密码。`commit.gpgSign` 为 true 时，提交会被拒绝，并提示在终端中提交，而不是做出用户配置不允许的未签名提交。
- **不用临时索引。** 「提交选中的代码块」就是先暂存这些代码块再提交。临时索引（PiS 的做法）需要 `GIT_INDEX_FILE`，而 `run` 有意移除它；除非同时改写真实暂存区，否则它会落后于新的 `HEAD`；失败后还多一个要清理的文件。
- **不检查运行状态。** 与「还原」一样，暂存和提交不等待 pi 结束运行；过期检查会拒绝在此期间被 pi 改动的代码块。

**后果。** 用来执行项目规则的钩子（格式化、提交信息检查）不会在 brandy 中的提交上运行；要求签名提交的仓库需要在终端中提交。被拒绝的过期调用会让对话框重新读取代码块。不提供修订上一次提交（amend）、不经暂存提交选中文件、推送和拉取请求。`add` 仍会运行 clean 过滤器，`reset` 和 `commit` 刷新暂存区时会对 stat 信息已变的条目运行 clean 过滤器，工作区中的 `apply` 还会运行 smudge 过滤器，与 `status` 和 `restore` 相同。提交若被 8 秒时限终止，可能留下过期的 `index.lock`，在删除之前会阻止 Git 操作；Diff 和 Revert 同样存在这一风险。

**备选方案。** 检查头部后应用页面发来的补丁文本（PiS；页面的缺陷或被攻破的渲染进程就能写入任意内容）；以更长的时间限制运行用户的钩子（信任后运行来自仓库配置的程序，输出面板也看不到）；按用户配置签名（仓库可以指定签名程序，输入密码的提示可能卡住）；配置了签名时仍提交未签名的提交（悄悄违反用户的策略）；按行暂存（第一个版本中，要与 diff 保持同步的状态太多）。

## ADR-043 — 始终允许：按受信任项目保存完全相同的 shell 命令

**背景。** #303 希望像 PiS 那样提供持久化的权限规则和「始终允许」（PiS 的 `internal/permissions/rules.go` 和 `grants.go`，通过 `PIS_RULES`、`PIS_GRANTS_FILE` 传给它的 bridge）。brandy 的授权原本只在会话内有效（ADR-010），用户每天都会批准的命令在每个新对话里都要再问一次。PiS 的做法不能照搬到 brandy：它的 bridge 自己把授权追加到一个全局文件，按工具和命令或路径匹配，在策略之前生效，规则里还有 `allow bash` 这种整条工具放行的写法。放到 brandy 里，已保存的授权会覆盖底线调用（ADR-026），一个项目里的授权会在其他所有项目生效，包括用户从未信任过的文件夹（ADR-021），还会重新引入移除「全部询问」时（ADR-010）要排除的全局放行。

**决定。** 只增加一项：审批对话框可以提供 **始终允许**（协议值 `Always allow`，显示为「在此项目中始终允许」），「设置 → 审批」列出已保存的命令，可逐条移除或全部移除。不提供用户编写的规则。

- **授权是什么。** 一个项目（信任键 `trust.Key`）中的一条完全相同的 shell 命令（`bash` 或 `powershell`），逐字节比较。没有模式、前缀、规范化或通配，授权覆盖的正是对话框显示的文本。编辑、读取和扩展工具从不保存：它们的对话框不显示完整输入，而且其中有风险的情况已经由底线处理。
- **什么可以保存。** 由 bridge 中的 `savable()` 判断：只有项目内的包变更。调用没有任何底线代码（任何模式下都如此，不只是自动授权），唯一的风险代码是 `destructive:package_change`，且整条命令是 `npm`、`pnpm`、`yarn` 或 `bun`，接 `install`、`add` 或 `remove`，后面是以单个空格分隔的词：每个词要么是一小组让变更留在项目内的选项之一（`-D`、`--save-dev`、`--frozen-lockfile` 等），要么是可带版本的注册表包名（`left-pad`、`@scope/name@^1.2`）。不允许 `-g`、`--global`、`--location`、`--prefix`、`--cwd` 或 `-C`，不允许路径、URL 或 Git 地址，不允许以 `.tgz`、`.tar` 或 `.tar.gz` 结尾的包名或版本（npm 会把它当作本地文件安装），不允许以 `.` 开头的版本（npm 把 `x@..` 当作路径），版本中不允许 `*`（bash 会按文件名展开它），不允许 `npm i` 这类别名，不允许 shell 语法，也不允许控制字符或格式字符。其他一律每次询问：整个底线、任何触及项目以外的命令（`outside_command`，包括只读：读取也能把凭据文件发到别处）、面向整台机器的安装（`pip`、`brew`、`cargo`，以及 npm、pnpm、bun 和 yarn 的全局安装，即 `destructive:package_install`；#334 起还包括 `link`、`config set`、`corepack enable`、`pnpm env use` 等 ADR-010 列出的命令，无论怎样加引号）、发布、递归删除、破坏性 Git、递归修改权限、通过选项运行程序（`rg --pre`），以及以后新增的任何风险代码。每次匹配时都会重新检查，所以手写的授权或在旧策略下保存的授权，都不能覆盖当前策略不允许保存的调用。
- **在哪里生效。** 只有 `trust.Info.GitAllowed` 成立时，Go 才传入 `BRANDY_AGENT_GRANTS_FILE` 和 `BRANDY_AGENT_GRANTS_WORKSPACE`：用户在 brandy 中信任了该文件夹（或 pi 的 `trust.json` 批准了它），且其资源没有变化。仅因 pi 在那里没有可加载内容而视为有效的文件夹，不使用已保存的授权。两个变量总会设置，不满足条件时为空，所以用户环境中的同名变量不起作用。缺少任一值时，bridge 既不应用授权，也不提供「始终允许」，照常询问。授权只匹配完全相同的工作区键，不匹配上级或子文件夹。
- **`tool_call` 中的顺序。** 计划模式拦截；审批关闭或完全权限；会话授权；`classify` 无风险则运行；**已保存的授权放行**（仅限可保存的调用）；自动授权下的底线和 AI 检查；对话框。因此已保存的授权和会话授权一样，也省去 AI 检查。
- **由谁写入。** 只有 Go（`internal/approvals`）写入，bridge 只读。bridge 提供「始终允许」时，Go 记住该请求（从它转发的标题中取 id、工具和命令；`tool` 和 `command` 两个键按原样精确匹配，与页面读取方式一致，标题中若还有 `Command` 或 `Tool` 则不记住；每个会话最多 32 条）。`RespondUI` 只处理对已记住请求的 `Always allow`：Go 根据记住的请求保存授权，从不采用页面提供的内容；保存前再次确认该会话启动时带有授权、且项目仍被明确信任，然后才把回答交给 pi。保存失败时返回错误，请求保持打开。若之后 pi 没有收到回答，且授权是这次回答新增的，Go 会把它删掉。其他回答，包括对其他扩展选择框回答的 `Always allow` 文本，都原样交给 pi。bridge 把这个回答当作只放行本次调用，不添加会话授权；若它没有提供该选项，则把 `Always allow` 当作拒绝。
- **存储。** brandy 数据目录中的 `approvals.json`，不在 pi 的配置目录中，也从不写入会话文件：`{"version":1,"grants":[{workspace, tool, command, created}]}`，权限 0600，通过 `atomicfile` 在 `<path>.lock` 锁下写入并在锁内重新读取，最多 200 条、1 MiB。Go 和 bridge 执行同样的检查，只要有一项不通过就一条都不应用（失败即关闭）：不是普通文件（符号链接也算）、在 Windows 以外的系统上组或其他用户可读或可写、超过大小上限、不是 JSON、含有上述以外的键（Go 也精确匹配键名，所以 `Version` 不是 `version`）、版本不同，或含有任何无效条目（例如命令中有控制字符或格式字符）。此时 bridge 在每个会话中通知一次（`GRANTS_DAMAGED`）；设置页显示原因并提供「重置」，把文件保留为 `approvals.json.corrupt-<time>` 并新建空列表。Go 从不覆盖损坏的文件。
- **撤销。** bridge 在每次原本要询问的调用时读取文件，所以「移除」和「全部移除」从下一次调用起在所有已打开的会话中生效。信任的变化与 `--approve` 一样，只对之后启动的会话生效；正在运行的会话在关闭前一直使用启动时的授权文件。

**后果。** 常见的「在这里永远允许 `npm install`」不再询问，而底线上或触及项目以外的任何调用都不能保存。策略只读命令文本：已保存的 `npm install` 会运行 `package.json` 脚本所做的一切，与用户选择「始终允许」时一样。已保存的命令以明文存放在 brandy 的数据目录中。项目不再受信任后，在其中保存的授权仍留在文件里，但在重新信任之前不在任何地方生效。每次需要询问的调用都会读取一个小文件。同一个 pi 中的其他扩展可以发送看起来像审批、并提供「始终允许」的选择框；但仍需用户选择，并且任何已保存的授权生效前，bridge 都会再次检查 `savable()`。bridge 没有使用新的 pi API；对话框多了一个选项，`TestAlwaysAllowRealPi` 在 pi 1.6.0 和 1.10.0 上检查保存、在本会话和新会话中的匹配、在运行中会话里的撤销，以及未受信任的情况。

**备选方案。** 像 PiS 那样由用户编写规则：`allow` 规则是匹配范围大于用户所见内容的模式，`allow bash` 是整条工具的全局放行（正是移除「全部询问」时排除的），而只会收紧的 `deny`/`ask` 规则需要新增解析器和第二套策略语言，收益很小；在有具体需求之前不做。由 bridge 写文件（PiS 的做法）：pi 进程中多了一个写入方，其中任何扩展都能模仿，还需要第二套锁实现。由页面发送授权（页面可以保存 pi 从未询问过的命令）。保存编辑和其他工具（它们的对话框只显示路径）。规范化空白或按前缀匹配（`ls` 这个前缀会匹配 `ls; rm -rf ~`）。只用一份全局列表（授权会跟随用户进入未受信任的文件夹）。

## ADR-044 — 只读审查更改，并核对结论

**背景。** #303 要求在更改面板中审查；ADR-042 涵盖了暂存和提交。审查是请 pi 读一组更改并报告其中的问题。可能出错的地方有三处：审查运行修改了文件（会编辑的「审查」不是审查，用户也没有批准编辑）；pi 看到的差异不是用户选择的那份（页面的缺陷或被攻破的渲染进程可以发送任意文本，仓库内容也可能夹带指令）；页面显示的结果与差异无关（问题指向从未显示的文件或行，或者「通过」却列出了必须修复的问题）。PiS 在页面中生成差异，并信任模型回复的文本。

**决定。** 由 Go 读取差异，bridge 只运行一次只读运行，结论经 bridge 对照该差异核对后才显示。

- **差异由 Go 生成。** `Agent.StartReview({sessionId, target, base})` 从会话而不是页面取得项目，通过 `run.go` 在 ADR-021 的信任检查之后、以固定参数用 `gitx.Review` 读取。审查内容：未提交（`HEAD` 到工作区，含未跟踪的文本文件）、已暂存（`HEAD` 到暂存区，第一次提交前也可用）、分支（`merge-base(base, HEAD)` 到 `HEAD`）。单个提交可以用基准 `HEAD~1` 做分支审查。
- **基准是数据，不是选项。** 以 `-` 开头、含空白或控制字符、不是 UTF-8 或超过 200 字节时，在运行任何 git 之前拒绝；之后用 `rev-parse --verify --quiet --end-of-options <base>^{commit}` 解析，后续命令只使用对象 ID。
- **有上限，截断要说明。** 差异以固定的格式参数读取，在 200 KiB 内最后一个完整代码块之后截断（`runCapped` 读完其余部分）。被截断和未包含的文件会告诉模型，也显示在对话记录行中；页面还会给出警告提示。
- **只有 Go 能发起审查。** Go 发送 `/brandy-agent-review start <json>`；`Manager.Prompt` 拒绝以该命令开头的任何消息，bridge 只接受 Go 发出的形状。差异放在每次审查随机生成的标记之间，仓库路径以 JSON 引号括起，模型被告知差异是数据。
- **整个运行只读，沿用计划模式的规则。** 审查模式与计划模式共用同一套限制（`applyTools`）：只读工具加结论工具。在 `tool_call` 中、审批之前，其他工具和计划模式会阻止的命令**直接拒绝，不询问**：询问会让一次点击就把审查变成编辑，想要修改的用户可以在审查之后再提。只读调用的审批和自动授权底线保持不变（ADR-026）；审查模式从不放宽它们。审查模式只在运行结束时（或空闲时取消）结束，而不是在收到结论时，所以同一轮中结论之后的调用仍受限制。重新打开会话时不会恢复。
- **结论是一次工具调用，并经过核对。** `brandy_agent_review_verdict`（注册时不活动；审查以外被阻止）接收 `{verdict, summary, findings[]}`。`validateVerdict` 要求键和类型完全一致、文本不含控制字符、每条问题的路径是差异中显示的文件且行位于同一个显示的代码块内、`approve` 没有 `error` 问题、`request_changes` 至少有一条。被拒绝的结论把原因返回给模型；三次之后审查以没有结论结束。
- **结果是 pi 的条目，不是 brandy 写的文件。** bridge 追加 `brandy-agent-review-result` 自定义条目（`done`、带原因的 `invalid`、`missing` 或 `cancelled`）；页面把它显示为结果行，从不把未经核对的回复当作结论。brandy 从不写会话文件。
- **API。** bridge 需要 `pi.registerTool`；它被加入 `missingApis`，缺少它的 pi 会在握手时失败，而不是在没有结论核对的情况下运行审查（ADR-030）。`TestReviewRealPi` 在最低和最新的固定 pi 版本上运行一次有效结论和一次无效结论。

**后果。** 审查无法通过已识别的工具和命令写入，但与计划模式一样它是规则防护，不是沙箱：解释器或没有被识别为写入的命令仍可能修改文件。计划模式允许的脚本运行器和构建工具（`npm test`、`make`、`bun run build`、`go test`）仍然允许，它们运行仓库自己的代码，而这些代码可能正是被审查的更改；差异中的文字可能诱导模型运行它们（提示词注入），挡在前面的只有会话的审批。未跟踪的符号链接显示为其目标文字，从不跟随，所以指向被忽略文件或 Git 内部文件的链接不会把文件内容带进审查；无法显示的未跟踪文件与因大小限制略去的文件分开列出。结论文字不得含控制字符或格式字符（双向覆盖）。显示行以外的问题（例如在被截断略去的文件中）不能作为问题报告；模型被要求写进摘要。运行一直没有开始的审查（没有模型、第一轮之前提供商出错）可能保持开启，直到「取消审查」；对话空闲时面板总会提供该按钮。结论的原因以英文显示，与模型收到的一致。拉取请求访问（`gh`、`glab`）不属于本决定。

**备选方案。** 在页面中生成差异（PiS；页面可以审查任意内容并声称是用户的更改）；审查期间每次写入前询问（一次点击就结束只读，审查中途的审批提示也是噪音）；收到结论时结束审查模式（同一轮中之后的调用会以正常工具运行）；从回复文本中解析结论（脆弱，而且回复可能引用差异中的结论）；为审查单独启动 pi 进程（启动成本翻倍，也丢失对话上下文）。

## ADR-045 — 面板宽度决定停靠切换点；调整宽度不会变成浮层

**背景。** 侧边栏（280 px）和右侧面板（360 px）原本宽度固定，停靠在 App 根元素宽度 900 和 1100 px 处切换，从而保证只停靠侧边栏时会话记录宽于 620 px、两个都停靠时宽于 460 px（#45）。让面板可调宽度（#32）后，固定的切换点就保不住这些下限：根元素 901 px 时 400 px 的侧边栏只剩 501 px。界面字号会缩放页面，所以切换点和宽度都要按缩放后的 CSS px 比较（P-076）。

**决定。** 保留会话记录的最小宽度，由宽度推出切换点（`lib/panel-widths.ts` 中的 `panelFit`）：根元素宽于侧边栏宽度 + 620 px 时侧边栏停靠，宽于两个宽度之和 + 460 px 时右侧面板在其旁停靠；用户关闭侧边栏时，只要侧边栏仍可停靠且根元素宽于右侧面板宽度 + 460 px，右侧面板就停靠。默认宽度下这就是原来 900 和 1100 px 的布局。调整手柄把面板限制在当前根元素宽度下仍能让已打开的停靠面板保持停靠的最大宽度（`panelWidthLimit`），所以拖动或按键不会切换布局；只有 Enter 或双击恢复默认宽度时可能切换。宽度是缩放前的 CSS px，和其他界面偏好一样保存在 brandy 的 `settings.json`（`sidebarWidth`、`rightWidth`），范围 220–440 px 和 280–640 px；超出范围或缺失的值按默认值加载，因此不需要提升设置版本。边缘移动时只改变根元素的 CSS 变量；拖动结束或按键停顿后才更新 React 状态、重新判断停靠并保存。

**后果。** 面板越宽，在越宽的窗口就会变成浮层：侧边栏 440 px 时在根元素 1060 px 而不是 900 px 处覆盖内容。手柄的 `aria-valuemax` 取决于窗口和另一个面板，分隔条模式允许这样做。指针移动量除以窗口宽度 / 根元素宽度，前提是两种引擎的指针坐标都不经过缩放；这一点只在 Chrome 中验证过。

**备选方案。** 固定切换点，停靠面板按剩余空间收窄（面板不能保持用户选择的宽度，而且每次调整窗口都要重新渲染 App 来计算）；固定切换点，把范围限制到不破坏下限（不存在这样的范围：默认宽度正好处在下限上）；按窗口比例设定宽度（改界面字号会改变面板宽度）。

---

## ADR-046 — 压缩阈值改为 pi 按模型的 reserveTokens

取代 ADR-038（#331）。

**背景。** ADR-038 只在一次运行结束后检查阈值，再调用 pi 的手动压缩 `ctx.compact()`。智能体工作中，一次提问往往就是包含许多工具轮次的长运行，上下文正是在其中增长；运行中只有 pi 自己的上限生效（128k 窗口 87.5%，1M 窗口 98.4%），所以这个设置在最需要的时候不起作用。手动压缩期间 pi 还会拒收提示，bridge 又在 TypeScript 里重复了 pi 的切分点计算（`hasSomethingToCompact`），这是 pi 内部逻辑的副本，会随版本漂移。pi 自己在运行的轮与轮之间、下一次回复之前检查 `contextTokens > contextWindow - reserveTokens`，并在那里压缩，不中止运行；期间发来的提示会排队。`reserveTokens` 按模型解析：先看 `compaction.modelOverrides["provider/model"]`，再看普通值，最后是 16,384。在 pi 1.6 到 1.10 中，`compaction.reserveTokens` 只决定何时开始压缩；摘要请求使用模型的输出上限，分支摘要另有 `branchSummary.reserveTokens`。

**决定。** `PiConfig.SetCompactAt` 保存 `settings.CompactAt`（0，或 50 到 95），并在 pi 的设置锁下，把它写进 pi 的 `settings.json`：对 `pi --list-models` 列出的每个模型写入 `compaction.modelOverrides["provider/model"].reserveTokens`。窗口为 `w` 时，阈值是 `w × 百分比 / 100`。只有同时满足以下条件，模型才会得到覆盖值：窗口已知；阈值不低于 `2 × keepRecentTokens`（按 pi 的方式解析）；覆盖值让压缩比 pi 自己的上限更早（保留量大于普通的 `reserveTokens` 或 16,384）。阈值低于 `keepRecentTokens` 的两倍时，压缩后保留的内容过一两轮就会再次达到阈值，所以这样的模型沿用 pi 的上限，也不计入已应用的数量；本决定的第一版把这种阈值抬高到这个下限，结果 64K 窗口选 50% 时实际在 62.5% 压缩，设置里却把它算作已应用。按 pi 的默认值（保留 20,000，预留 16,384），写入的保留量如下：

| 窗口 | pi 的上限 | 50%     | 60%     | 70%     | 80%     | 90%     | 95%    |
| ---- | --------- | ------- | ------- | ------- | ------- | ------- | ------ |
| 32K  | 48.8%     | 不写    | 不写    | 不写    | 不写    | 不写    | 不写   |
| 64K  | 74.4%     | 不写    | 不写    | 19,200  | 不写    | 不写    | 不写   |
| 128K | 87.2%     | 64,000  | 51,200  | 38,400  | 25,600  | 不写    | 不写   |
| 200K | 91.8%     | 100,000 | 80,000  | 60,000  | 40,000  | 20,000  | 不写   |
| 1M   | 98.4%     | 500,000 | 400,000 | 300,000 | 200,000 | 100,000 | 50,000 |

32K 窗口各档以及 64K 窗口的 50% 和 60% 不写，是因为阈值低于 40,000 个 token；其余「不写」是因为所选比例不比 pi 的上限更早。窗口取自列表的上下文列，精确到 K 或 M 的十分之一；阈值的偏差最多是窗口的 `(1 − 百分比) × 5%`（1,048,576 窗口、50% 时为 2.3 个百分点）。`pi --list-models` 的输出既没有表头、也不是 pi 的 "No models available." 提示时报错，不做任何修改，因为空列表会删除 brandy 写入的覆盖值。brandy 把写入的每个值记在 `settings.CompactOverrides` 中，只在覆盖值仍是这个值时才修改或删除它；用户自己写的 `reserveTokens` 会保留，并在结果中列出（`CompactAtResult.Kept`）。关闭设置会删除 brandy 写入的值，以及因此变空的对象，并且不会凭空创建原本不存在的 `settings.json`。在应用内做了会改变 pi 模型列表的操作（保存或删除提供商、登录完成）之后，页面以 `CompactAtStored`（-1）代替百分比调用 `SetCompactAt`（`modelsChanged`），由 Go 写入它保存的阈值，阈值关闭时什么都不写。`SetCompactAt` 从列出模型到保存 brandy 设置全程持有一把互斥锁，并在锁内读取已保存的百分比：列模型要几秒钟，如果由页面带着百分比来写，这次写入可能在用户改选别的值之后才完成，把旧值写回去。`SaveProvider` 和 `RemoveProvider` 自己不写阈值，所以「提供商已保存，但阈值没写成」会在页面刷新之后单独报告；只要 `models.json` 已写入，页面就会发起写入，重新读取配置失败时也一样。阈值开启时，设置中始终显示 `settings.CompactOverrides` 的条目数，「重新应用」会把已保存的百分比再写一次；写入进行期间这两个控件都不可用。bridge 不再压缩，`BRANDY_AGENT_COMPACT_AT` 和 `brandy-agent:compaction` 状态已删除；页面直接显示 pi 自己的原因 "threshold"。

**后果。** pi 在运行中途也会按所选比例压缩，从不中止运行，期间发来的提示会排队。`TestThresholdCompactionRealPi` 在 pi 1.6.0 和 1.10.0 上验证：工具轮次的回复达到窗口的 60% 后，依次出现 reason 为 "threshold" 的 `compaction_start` 和 `compaction_end`，然后是这次运行的最后回复和 `aborted: false` 的 `agent_settled`。brandy 只在这些用户操作之后写 pi 的 `settings.json`，所以以其他方式出现的模型（pi 升级、在 brandy 之外添加凭据）使用 pi 自己的上限，直到发生上述操作之一或用户点「重新应用」；设置中有说明。窗口较小的模型不受这个设置影响（见上表）。pi 在会话启动时读取设置，所以修改只对之后启动的会话生效。模型选择器中的「自动压缩」开关（`compaction.enabled`）仍会关闭压缩。用户主动发起的压缩仍走手动路径，所以期间发送的消息仍会被暂扣（ADR-038 的暂扣机制，`compactionBlocksPrompt`）。

**已知限制。** 两个文件不是作为一个事务写入的：先写 pi 的 `settings.json`，再写 brandy 的 `settings.CompactOverrides`。第二步失败时，`SetCompactAt` 会报告，而 pi 的文件里留下了 brandy 没有记录的值。再次选择同一比例会认领它们，因为它们与 brandy 要写的值相同；改选其他比例或关闭设置时，它们被当作用户自己的值保留下来并在设置中列出，需要手工从 pi 的 `settings.json` 中删除。设置中最多列出三个被保留的模型，其余只给数量。由没有写 pi 设置的旧构建保存的阈值，在点「重新应用」之前显示「已应用到 0 个模型。」。brandy 没有登出入口；pi 不再列出的模型的覆盖值会留到下一次写入时删除。应用内还有两类可能改变 pi 模型列表的操作不会触发写入：增删扩展路径或包（扩展可以用 `registerProvider` 增减模型），以及切换 pi 可执行文件；这些情况用「重新应用」。`models.json` 损坏时，pi 仍以退出码 0 结束，只列出内置模型，此时的写入会删除 brandy 为自定义提供商的模型写的覆盖值；修好文件后点「重新应用」。

**备选方案。** 保留 bridge，在 `turn_end` 提交 `compaction` 边界草稿（不会中止运行，但 bridge 仍要自己选切分点并生成摘要；pi 导出了 `findCutPoint` 和 `compact`，没有导出处理投影的 `prepareCompaction`，又要复制 pi 内部逻辑）。从会话的 `get_available_models` 读取精确窗口（需要运行中的会话；列表的舍入误差足够小）。每次启动应用时重写覆盖值（会在没有用户操作时写 pi 的设置）。在 `SaveProvider` 和 `RemoveProvider` 内部重写阈值（`models.json` 写成功后阈值失败，会让整次保存看起来失败；为此增加结果类型会扩大 IPC 表面，而登录没有对应的调用）。去掉百分比设置，只依赖 pi 的上限（#303 的需求仍未满足）。
