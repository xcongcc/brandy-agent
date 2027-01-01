# 陷阱、错误与修正

[English](pitfalls.md) | 简体中文

这个文件用来避免重复踩同一个坑。每条记录说明发生了什么（或经检查证实的情况）、后果，以及防止再次发生的规则。

## RPC 与 pi

### P-001：RPC 项目信任没有 UI
**证据。** pi CLI 中的 `createProjectTrustContext` 传入
`hasUI: isInitialRuntime && trustPromptMode === "interactive"`。bridge 扩展的
`project_trust` 处理器看到 `hasUI: false`；没有弹出对话框，项目扩展一直没有加载。
**规则。** 在应用里检测信任，在应用里询问，只有用户同意后才传 `--approve`。不要依赖 RPC 中的 `project_trust` 扩展钩子。

### P-002：项目本地资源需要 `--approve`
**证据。** 不带 `--approve` 时，`get_commands` 没有列出本地扩展
`.pi/extensions/demo.ts`；带上 `--approve` 后就会列出。
**规则。** 信任是会话启动时的标志。改变信任状态必须重启会话进程。

### P-003：`ctx.ui.custom()` 在 RPC 中不可用
**证据。** pi 的 RPC 扩展 UI 文档写明：`custom()` 返回 `undefined`；
终端输入、自定义编辑器、主题和组件工厂都是空操作。
有些扩展退回到文本或选择框；`ask_user_question` 有 RPC 回退；`pi-subagents` 有一套可选的主机组件协议，我们没有实现。
**规则。** 实现我们能做的每个 RPC UI 原语；检测只在 TUI 中有效的行为并说明。绝不假装自定义组件已经渲染。

### P-004：扩展状态和 widget 流量很吵
**证据。** 安装 16 个包后启动，在第一次提示前发出约 20 个 UI 请求
（powerline widget、LSP 状态、子代理状态、goal、loop）。有些字符串包含 ANSI 转义和 TUI 边框字符。
**规则。** 去掉 ANSI，按 key 去重，限制可见标签数量，把完整状态放进抽屉，原始 TUI widget 需要显式开启（默认关闭）。不要把所有 `setWidget` 都内联渲染。

### P-005：JSONL 分帧不是 `readline`
**证据。** pi 文档指出：只能按 LF 拆分；U+2028 和 U+2029 在 JSON 字符串里合法，而 Node 的 `readline` 会把它们当换行。
**规则。** 读取字节直到 `\n`，去掉可选的 `\r`，再解析。写命令时，如果写入端按行处理，要转义 U+2028/U+2029（我们写 JSON 行；Go 编码器默认会转义，但要测试）。

### P-006：stdout 背压会卡住 pi
**证据。** pi 文档指出：客户端停止读取会让进程卡住。
**规则。** 单独的读取 goroutine，有界队列，增量合并，不阻塞 mygo 主线程。

### P-007：关闭不是 `kill`
**证据。** pi 文档指出：关闭 stdin 会开始有序关闭；SIGTERM/SIGHUP 也一样；第二个信号会立即退出。扩展可能需要时间。
**规则。** 关闭 stdin，等约 3 秒，再 kill。退出事件要带上 stderr 尾部。没有用户意图时，绝不静默杀掉正在运行的轮次。

### P-008：一个会话，一个写入者
**证据。** pi 不阻止两个进程打开同一个会话文件。pi-gpui 用 lease 文件，终端版 pi 没有。
**规则。** 应用内一个会话最多打开一次。绝不静默地跑两个写入者。
**现状。** 没有写 lease。在一个应用实例内，agent manager 按绝对路径占用会话文件，等前一个写入进程退出后才启动新的；页面重新加载时先停止所有会话（ADR-039）。mygo 的单实例锁让同一应用的第二次启动不会运行自己的 manager。未覆盖：打包应用旁的 `bun run dev` 构建（锁各自独立，但都使用 `~/.brandy-agent/`）、指向同一文件的两个路径（符号链接），以及使用 brandy 档案的其他 pi。

### P-009：恢复会话会卡在 `get_messages`
**证据。** 243 条消息，566 KB，含启动约 1.5 秒。
**规则。** 先从 JSONL 画出界面，同时启动 pi，之后再对齐。不要让窗口或输入框等待 pi 启动；提示先排队，就绪后发送。

### P-010：子代理会话污染会话列表
**证据。** `~/.pi/agent/sessions/--cwd--/<session>/<run>/<id>/run-0/session.jsonl`
里是子会话。简单的递归扫描会把它们当聊天列出来。
**规则。** 只有工作区会话目录的直接子项才是主会话；嵌套文件标记为子代理运行，并从主列表隐藏。

### P-011：`get_messages` 包含 UI 必须映射的角色
**证据。** 返回的角色有 `system`、`user`、`assistant`、`toolResult`、
`custom`；系统消息包含提示分段和工具。
**规则。** 绝不把系统消息渲染成聊天。按 `toolCallId` 配对工具调用和结果；显式处理 custom/display 消息。

### P-012：恢复时模型可能不可用
**证据。** ThinkRail 规格说明：保存的会话模型可能不在当前提供商目录中；静默回退会按另一个模型计费。
**规则。** 显示保存或选择的模型；如果 pi 报告不可用，阻止发送并要求用户选择模型。绝不静默运行另一个模型。

### P-013：认证需要 TTY
**证据。** `pi auth login` 在没有交互终端时报错；pty 原型可用。
**规则。** 登录用 pty，输出通过带类型的 IPC 传输，绝不写日志，也不自己持久化凭据。

### P-014：登录输出可能包含密钥
**规则。** pty 缓冲区只放在内存，关闭时清空；不要写入日志、诊断或崩溃报告。要提醒用户终端是凭据暴露面。

### P-015：扩展 API 漂移
**证据。** pi 1.x 增加或修改扩展字段；bridge 必须在支持的版本范围内工作。在 pi 1.6.0 和 1.6.1 上，`session_start` 抛错的 bridge 只产生 `extension_error`，pi 仍响应 `get_state`，会话曾因此在审批只初始化一半时报告就绪；`pi.on` 注册未知事件名不会报错，所以 `tool_call` 改名会让审批无声失效。
**规则。** bridge 检查自己调用的 API，Go 在会话就绪前要求 bridge 握手；缺少 API 或启动失败时拒绝会话（ADR-030）。只有标题与自动授权的 AI 判断（`streamSimple`）以及树导航（`navigateTree`）会降级。事件名无法在运行时检查：CI 在固定的最低版本和最新已测 pi 上证明九个 `pi.on` 事件都会触发（`bridgeEvents`、`scripts/test-real-pi.sh`）。对于 CI 尚未测过的 pi 版本，这个缺口要等对应的 Dependabot PR 运行测试后才补上。

## 前端与性能

### P-016：O(n²) 流式更新
**证据。** PI-Desktop ADR 0242 指出：每个 token 都发送累积快照，是长轮次变慢的根因。
**规则。** 传输格式只传增量；16 ms 合并器；边界前立即发送；在 `message_end` 替换整条消息。

### P-017：每个 token 重渲染整个会话记录
**证据。** PI-Desktop ADR 0130 指出：已挂载的行保留了 React 树、Markdown AST 和 Shiki token；每帧 memo 会遍历每一行。
**规则。** 虚拟化或窗口化会话记录，按稳定 ID 对行做 memo，把实时尾部放在单独组件里，未变化的块不要重新解析 Markdown。

### P-018：Markdown/HTML 注入
**规则。** Streamdown 在渲染代理提供的 HTML 前会加固和净化。不要加绕过这条管线的自定义 rehype 插件。绝不让 webview 导航到模型提供的链接；只在用户明确点击时通过操作系统打开 `http(s)`/`mailto` 链接，绝不把 `data:` URL 当可信内容。

### P-019：巨大的工具结果
**证据。** 工具结果可能包含 base64 图片和数千行文本。
**规则。** 给渲染器的每个事件限制字节数；按需流式加载或展开；完整输出留在 pi 的文件里，或按路径获取。截断要如实显示。

### P-020：滚动和用户抢控制权
**规则。** 只有用户在底部时才跟随尾部；向上插入历史时保持锚点；用户阅读时绝不强制滚动。

### P-021：输入法和发送快捷键
**规则。** 先把输入法确认用的 Enter 留给输入法，再处理应用建议和发送。部分 WebView 在 `isComposing` 已变为 `false` 时仍会报告 `keyCode === 229`。文本字段上的每个 Enter 处理都先检查 `lib/ime.ts` 的 `isImeEnter`。在桌面版用中文和日文输入法验证确认键及下一次普通 Enter。

## 桌面外壳

### P-022：Finder 的 PATH
**证据。** pi-gpui 的原则和文档指出：从 Finder 启动的应用不会继承 nvm/fnm/Bun 的 PATH。
**规则。** 按顺序解析 pi：显式设置、继承的 PATH、常见安装位置、用户登录 shell（`$SHELL -lic 'printf ...'`，带超时）。结果缓存。

### P-023：窗口闪白
**规则。** 把 `BackgroundColor` 设为页面背景色，并在
`OnReadyToShow` 时显示，保证首帧观感。

### P-024：红绿灯按钮和自定义标题栏重叠
**规则。** 使用 `TitleBarHiddenInset`，遵守 `--mygo-titlebar-*` CSS 变量，标记拖拽区域，交互控件保持 `no-drag`。测试 macOS 浅色、深色和全屏。

### P-025：有运行任务时退出
**规则。** 提示正在运行的会话数量；给出取消和退出选项；关闭 stdin 让 pi 有序关闭；绝不静默留下孤儿子进程。

### P-026：可信页面加不可信内容
**规则。** 应用页面是可信的，可以调用 Go。不要在其中渲染第三方 HTML。用户 HTML 预览要用净化后的 Markdown，或独立的不可信 webview/自定义 scheme。

### P-027：日志泄露提示词和密钥
**规则。** 只记录运行元数据。绝不记录消息内容、pty 输出、token、`.env` 值或认证头。诊断包要脱敏。

## 流程与文档

### P-028：静默的语义合并
**证据。** pi-agent-desktop 的所有权文档指出：结构性漂移可能干净地合并，但结果是错的。
**规则。** 我们不分叉上游应用。对 bridge 和 pi 类型，保留一个小兼容层和测试，不复制大段代码。

### P-029：范围蔓延成 IDE
**证据。** ThinkRail/PI-Desktop 的功能列表；数百个 ADR。
**规则。** V1 是桌面编码代理，不是 IDE。延后清单要明确。每个面板都要用日常流程证明自己值得存在。

### P-030：靠假设而不是测量
**规则。** 性能、内存、启动和信任行为都要测量，并记录在 `testing.zh.md`。推断在文档和聊天中要标明。

### P-031：不要重复注册已安装扩展的工具（Q6）
**背景。** 用户的安装里已有 `todo`、`ask_user_question`、`subagents`、
skills，以及 guard/status 扩展。注册我们自己的版本会遮蔽它们或造成双重提示。
**规则。** bridge 只注册 `brandy-agent-*` 命令和会话状态。绝不注册 `todo`、
`ask_user_question`、`plan` 或 `subagents`。UI 渲染已安装工具的结果，并通过已安装 ask 扩展的 RPC 回退来提问。

### P-032：不要对 guard 包重复提示
**背景。** `cc-safety-net` 之类的包可能已经拦截工具调用。两个 guard 会产生两次批准，让用户困惑。
**规则。** 从 `get_commands` 和包列表检测已知 guard 包和命令；存在时默认关闭我们的 guard；说明当前启用的是哪个 guard。

### P-033：mygo dev 和单独的 Vite 服务器抢端口
**背景。** 先运行 `bun run dev:web` 做浏览器 QA，再运行 `mygo dev`，mygo 的开发服务器会因为 `Port 5173 is already in use` 启动失败，不过应用仍会加载已有的服务器。
**规则。** 运行 `mygo dev` 前停掉独立的 Vite 服务器，或为该次运行设置不同的 `devUrl`/端口。记录应用实际加载的是哪个服务器。

### P-034：即发即忘的扩展 UI 不是阻塞项
**现象。** 第一次真实会话出现“扩展正在等待输入”，因为每个 `extension_ui_request` 都被当成对话框。
**原因。** 启动包会发出 `setStatus`、`setWidget`、`notify`、`setTitle`
和 `set_editor_text`；只有 `select`/`confirm`/`input`/`editor` 会阻塞。
**规则。** 把即发即忘和对话框分开；绝不把即发即忘请求报成错误。保存状态和 widget，只把真正的对话框放进队列。

### P-035：用量对象各不相同，每次读取都要防护
**现象。** 一个没有 `usage.cost` 的合成会话测试数据，在用户扩展里触发
`totalTokens` 错误，也让前端有渲染风险。
**规则。** 在边界处规范化用量（`normalizeUsage`），每次显示或统计读取都要防护。旧会话或手工构造的会话里可能存在没有用量的助手消息，即使 pi 正常会写用量。

### P-036：HMR 重载会丢失当前会话（仅开发环境）
**现象。** 编辑前端代码会重载 webview；当前会话回到首页状态，因为状态存在内存里。
**规则。** 不要把它当生产行为。QA 时用开发深链（`BRANDY_AGENT_OPEN_SESSION` /
`?session=`）重新打开。开发和生产环境中的整页重新加载都会停止所有会话（ADR-039），重新列出打开中的已保存会话，并只启动上次选中的那个；热模块替换不加载新页面，不停止任何会话。

### P-037：用构造的历史记录 `--session` 恢复可能弄坏扩展
**证据。** 手写的一条种子助手消息没有 `usage`，让已安装扩展在第一次提示时抛错；同样的提示在 pi CLI 里加 `--no-session` 可以工作。
**规则。** QA 测试数据必须像 pi 自己的输出（包含 usage 和 model 字段）。不要因为测试数据格式不对就断定应用坏了。

### P-038：计划模式必须保留只读 shell 访问
**现象。** 计划模式的第一版直接移除了 `bash`，模型只能用文件工具查看项目。
**规则。** 计划模式保留 `bash`/`powershell`，在 `tool_call` 中拦截会修改状态的命令；不要把“只读”等同于“没有 shell”。

### P-039：快速会话记录迁移的竞态
**现象。** 恢复的会话先画出快速记录，随后会话 key 从临时路径 key 变成 pi 的应用 id，条目消失了。
**规则。** `openSummary` 在迁移前同时等待记录读取和 pi 启动完成，并使用当前存在的条目；遇到未知应用 id 时先缓冲事件。

### P-040：状态 UI 和对话框 UI 是不同协议
**现象。** 启动包看起来像阻塞对话框，因为每个 `extension_ui_request` 都被报成错误。
**规则。** 即发即忘（`notify`、`setStatus`、`setWidget`、`setTitle`、
`set_editor_text`）只更新状态；只有 `select`/`confirm`/`input`/`editor`
进入阻塞对话框队列。

### P-041：用量对象没有保证
**现象。** 一个没有 `usage` 的合成会话让已安装扩展在 `totalTokens` 上抛错；前端防护避免应用再添一个自己的故障。
**规则。** 摄入时规范化用量；渲染时把 cost/tokens 当可选字段。

### P-042：bridge 源码必须带版本
**现象。** 改了 `bridge.ts` 但没有提升 `bridge.Version`，pi 会继续从应用数据目录加载旧文件。
**规则。** 源码一变就提升 `internal/bridge/bridge.go` 的 `Version`；`Ensure` 会写新文件并删除旧的 `brandy-agent-bridge-*.ts`。

### P-043：批准文案要有人能理解的风险标签
**现象。** 第一个批准对话框显示原始正则表达式，用户没法据此判断。
**规则。** 把检测规则映射成标签（“递归删除”“安装软件包”“工作区外”），并附上命令或路径。

### P-044：信任决策归应用所有，但要兼容 pi
**现象。** RPC 没有信任 UI；不带标志时项目资源会静默不加载。
**规则。** 读取 pi 的 `trust.json`，把 PiS 的决策存在应用设置里，只有用户同意后才传 `--approve`。绝不写 pi 的信任文件。

### P-045：Q6 扩展冲突
**现象。** 检测到 `cc-safety-net` 时会和内置批准 guard 双重提示；通用注册 `todo`/`ask` 会遮蔽用户工具。
**规则。** 检测已知 guard，除非强制否则默认关闭我们的 guard；bridge 命令用 `brandy-agent-*`；绝不注册 `todo`、`ask_user_question`、`plan` 或 `subagents`；已安装 plan 命令时展示它，不要声称自己有。

## UI 系统、Markdown 与打包

### P-046：未分层按钮重置压过 Tailwind 工具类
**现象。** 禁用的发送按钮显示灰色圆底上的深色箭头，菜单和工具栏按钮上的 `text-subtle` 也不生效。
**原因。** `button, input, textarea { color: inherit }` 没有放进层。Tailwind
工具类位于 `@layer utilities`；未分层的 CSS 无论优先级如何都会赢。
**规则。** 把元素重置放进 `@layer base`。Tailwind 工具类需要覆盖全局元素选择器时，绝不把选择器放在层外。

### P-047：源映射让内嵌应用膨胀
**现象。** Markdown 渲染器合入后，发布版 `.app` 从 14.4 MB 涨到 43.8 MB；
`frontend/dist/assets` 有 687 个文件，其中 21 MB 是 `.map` 文件。
**规则。** 只有需要单独调试产物时才生成生产源映射。Vite 生产构建设置 `sourcemap: false`；应用恢复到 22.7 MB。

### P-048：不要宣传没有接上的快捷键
**现象。** 命令面板显示 `⌘⇧T`、`⌘⇧C` 和 `⌘⇧M`，但只有面板显示它们，按键没有反应。输入框写着“按 Esc 停止”，但没有全局 Escape 处理器。
**规则。** 每个展示的快捷键都必须在窗口级按键处理器里实现并测试。Escape 要加条件：Base UI 对话框（`[data-slot="dialog-popup"]`）、菜单或待处理的扩展对话框打开时跳过；检查 `defaultPrevented`，让输入框的建议菜单可以消费它。

### P-049：外部链接让 webview 导航
**现象。** 点击 Markdown 链接会用目标站点替换应用页面。
**规则。** 在文档级拦截 `http:`、`https:` 和 `mailto:` 锚点，阻止默认行为，调用 shell 的 `OpenExternal`。跳过组件已经处理的事件（例如提供商文档链接）。

### P-050：Streamdown 数学公式需要显式开启单美元符号
**现象。** `$O(1)$` 被原样显示，尽管数学插件和 KaTeX CSS 都已引入。
**原因。** `@streamdown/math` 的 `singleDollarTextMath` 默认是 false。
**规则。** 用 `createMathPlugin({ singleDollarTextMath: true, errorColor: "var(--danger)" })` 构建插件。KaTeX CSS 只导入一次。表格、围栏代码和 `$$` 块用默认插件就能工作。

### P-051：空白实时会话隐藏了起始卡片
**现象。** 已有会话后点击“新建聊天”，显示大片空记录，只有“新建聊天”，而初始首页显示三个起始操作。
**规则。** 任何活动会话只要没有解析出的条目、也没有错误或加载中的运行，就渲染 `EmptyState`，不要只在没有活动会话时渲染。

### P-052：设置里显示占位符而不是检测到的 pi
**现象。** `settings.piPath` 未设置时，pi 可执行文件字段为空，尽管 bootstrap 已经有 `pi.path`；用户看到占位路径，不知道实际用的是哪个。
**规则。** 用 `settings.piPath ?? pi.path` 初始化可编辑字段；两者都不存在时，才把“Auto-detect pi”当占位符。检测可能在对话框挂载后才完成，所以每次打开对话框都重新同步字段；之后配置或检测到的路径变化时，只有字段仍是上次同步的值才跟随更新，绝不覆盖未保存的修改。

### P-053：shadcn 的 `muted` 是背景色，不是文字色
**现象。** 用户气泡和行内代码变成深灰色，因为应用的文字 token `--muted`
同时是 shadcn 的 `--muted` 背景 token。
**规则。** 应用次级文字用 `--subtle` / `text-subtle`；shadcn 的 `--muted`
映射到 `--surface-2`，`--muted-foreground` 映射到 `--subtle`。不要把一个 Tailwind 颜色 key 复用于两个含义。

### P-054：虚拟化替换的不只是列表组件，还有滚动所有权
**现象。** 把 Virtuoso 换成 `useVirtualizer` 后，最初挂载了全部 300
行，因为测试环境让滚动容器长到内容高度。限制高度后，滚动到最新和流式增长都需要重写；Virtuoso 的 `followOutput` 和 `atBottomStateChange` 在 TanStack Virtual 里没有对应物。
**规则。** 虚拟化会话记录需要一个所有者负责：受限的滚动元素、底部阈值、贴底状态、追加行为、行延迟增长和跳到最新。提交前用临时浏览器测试环境把五项都测一遍。用 flex 父容器和 `min-h-0` 限制滚动元素；webview 测试显示全部行是布局失败，不是虚拟化成功。

### P-055：直接升级大版本可能拆开传递依赖
**现象。** `katex` 作为直接 CSS 依赖从 0.16 升到 0.19，而
`@streamdown/math` 继续解析自己的 KaTeX 0.16。0.16 的标记使用 `.base`、`.strut`、`.sizing`，而 0.19 的 CSS 已改名为 `katex-*`，导致上标、下标和上下限按原尺寸显示。修复方式是在 `package.json` 用 override 让所有 KaTeX 保持直接依赖的版本。
**规则。** 更新同时作为传递依赖存在的直接依赖时，检查 `bun pm ls <pkg>`，实际跑一遍使用它的 UI（数学公式、高亮、图标），使用方接受新版本时用 override 消除版本拆分。不要静默假设最高版本就是渲染器使用的版本。重复版本没有好处时，优先选和使用方匹配的直接版本。

### P-056：macOS 符号链接工作区路径产生重复项目
**现象。** 打开 `/tmp/brandy-agent-p0` 新增一个项目，再打开它真实的 pi
会话（记录的是 `/private/tmp/brandy-agent-p0`），又新增一个同名项目。
**规则。** 比较和持久化前先规范化工作区路径：`filepath.Abs`，再
`filepath.EvalSymlinks`，再 `os.Stat`。bootstrap 时以及添加或删除项目时，按规范路径去重已有最近项目。页面显示规范路径的最后一段（`pathName`）。

### P-057：`git worktree list` 返回规范路径
**现象。** 在 `/var/...` 下创建的 worktree，在 `git worktree list` 里显示为
`/private/var/...`，集成测试比较不同字符串，找不到它。
**规则。** 返回前用 `filepath.EvalSymlinks` 规范化 porcelain 输出里的 worktree 路径。创建时保留用户输入的路径；比较和删除用规范形式。

### P-058：项目级 MCP 覆盖可能只带 `enabled`
**现象。** 合法的项目 `mcp.json` 条目如
`{"docs": {"enabled": false}}` 没有 command 或 URL。把它当成新服务器会丢掉用户级传输字段。
**规则。** 按名称把项目条目合并到用户条目上，项目条目省略 command/args/URL/type 时保留用户条目的值。只替换项目显式设置的传输字段；`enabled`、`exposure`
和 `description` 可以独立变化。

### P-059：翻译必须在渲染时执行，不能在缺少 locale 的 memo 里执行
**现象。** 在构建 `useMemo` 值（例如命令面板分组）时调用 `t()`，会存下英文文案；切换语言会重渲染根节点，但 memo 不重算，部分 UI 仍是英文。模块作用域调用 `t()` 对起始标签有同样问题。
**规则。** 源字符串保持为稳定数据，在渲染时调用 `t()`，或把 locale 放进 memo 依赖。根节点订阅 locale 变化，普通的渲染期查找就会刷新。不要留下重复的字典 key：TS1117 能抓到，但要删除过时的范围，而不是重命名其中一份。

### P-060：GitHub Actions 大版本更新需要检查使用方
**现象。** action 版本落后几个大版本。`upload-artifact` v7 和
`download-artifact` v8 基于 ESM，v8 把 digest 不匹配从警告变成硬错误。
`action-gh-release` v3 跑在 Node 24 上。
**规则。** 每个 action 固定到提交 SHA，版本写在注释里（`checkout@<sha> # v7.0.1`），由 `scripts/workflows.test.ts` 检查；同一次运行产生的制品要一起用 `upload-artifact` v7 和 `download-artifact` v8，保证哈希一致；重跑时保留 `action-gh-release@v3` 的 `draft: true`。Windows 在 Ubuntu 上用 NSIS 构建，macOS 在 macOS 运行器上构建；Linux 运行器不能做临时签名或生成 DMG。

### P-061：PTY 退出可能和最后一次输出读取竞态
**现象。** pty 登录测试本地通过，Ubuntu CI 失败，报
`missing echo: "Login prompt\r\nhello\r\n"`；进程以 0 退出，但读取端没有送出最后的 `got:hello`。
**规则。** 保留 `readDone` channel。`cmd.Wait` 之后，等读取端排空（要有超时，防止子进程占着 pty），再关闭 `ptmx` 并发退出事件。登录窗口不能在最后一行可见前消失。

### P-062：产品改名会改变应用数据目录
**现象。** PiS 构建打开后是默认偏好，没有信任决策，因为 mygo 从显示名推导用户数据路径；旧的 `Pi Mygo` 目录还在磁盘上，直到手动删除。
**规则。** 把数据迁移当成单独的显式决策。改名时保留旧目录不动，不删除也不半合并；用户确认没有设置需要复制后再删。将来的迁移只能复制设置、信任和窗口状态。不要让两个应用身份指向同一个目录。

### P-063：正则表带不了标签
**现象。** 智能批准对 `RegExp` 数组调用 `rule.re.test(...)` 和
`rule.label`。这个数组是可执行 JavaScript，所以只有遇到有风险的 bash 命令时才失败。
**规则。** 把正则和它的风险 id 放在同一个对象里，用 `.map((rule) => rule.re)`
导出会修改命令的正则。用 Vite+ 对 bridge 做类型检查；只 grep bridge 文本的 Go 测试抓不到这个问题。

### P-064：Vite+ 的类型感知检查包含内嵌 bridge
**现象。** `vp check` 会跟踪 `internal/bridge/bridge.ts`，并报告缺少
`@earendil-works/pi-coding-agent` 模块，尽管 bridge 运行在 pi 里，不在前端。
**规则。** 在 `internal/bridge/pi-coding-agent.d.ts` 声明这小组外部扩展接口，并在把动态工具输入转成字符串前做防护。不要用 ignore 模式把整个 bridge 静音；类型检查器在那里发现了真实的批准表 bug。

### P-065：Netlify 识别的是 bun.lockb，不是 bun.lock
**现象。** Netlify 在文档构建命令前运行了 `npm install`，因为仓库用的是文本
`bun.lock`，而 Netlify 文档中的自动 Bun 检测针对 `bun.lockb`。
**规则。** 手动部署时本地构建并上传 `docs-user-build/`。用 Git 集成时，显式设置
`bun install --frozen-lockfile && bun run docs:build`，并检查部署日志。不要加第二个锁文件。

本地构建不需要生产源地址。只在获准的部署环境中配置它。

### P-066：Vite+ 取代了单独的 tsc 命令
**现象。** `tsc -p frontend/tsconfig.json` 和 `tsc -p tsconfig.json`
重复了 `vp check` 已经做的类型检查。`build:web` 也跑了 tsc。
**规则。** 只保留一个类型检查入口：`bun run check:web`。完整入口是
`bun run check`。用一个临时类型错误确认 Vite+ 会跟踪前端和根配置。不要加第二条 tsc 路径。

### P-067：草稿发布不提供更新
**现象。** 发布工作流运行 `45369540750` 通过，创建了草稿 `v0.0.3`。
GitHub 仍把 `0.0.2` 报告为最新公开版本。更新源仍返回 `0.0.2`。
**规则。** 发布工作流变绿不等于发布。检查制品后运行
`gh release edit vX.Y.Z --draft=false --latest`，再确认 `isDraft=false` 和
`isLatest=true`。草稿不是更新源。

### P-068：pi 自定义消息没有 role 包装
**现象。** 后台任务通知等带 `"display": true` 的 `custom_message`
条目从未出现在记录里。Go 读取端把条目的 `content` 放进 `Entry.message`，但前端期望带 `role` 和 `content` 的消息对象，于是跳过了每条通知。
**规则。** pi 把 `custom_message` 写成顶层的 `{customType, content, display}`。把非消息形态的 `Entry.message` 当作自定义消息的 content，同时继续接受旧的 `{role:"custom", content}` 形状。

### P-069：项目信任也覆盖祖先目录的 `.agents/skills`
**现象。** 打开 `repo/packages/app` 没有弹出信任对话框，尽管
`repo/.agents/skills` 存在。PiS 没看到资源，用 `--approve` 启动 pi，于是 pi 在没有 PiS 决策的情况下加载了祖先 skills。
**规则。** 对齐 pi 的 `hasTrustRequiringProjectResources`：检查工作区的
`.pi` 资源，以及工作区和每一级祖先的 `.agents/skills`，排除用户的
`~/.agents/skills`。用临时 home 测试祖先目录的情况。

### P-070：改名的新路径在 `--numstat -z` 里排第二
**现象。** 重命名并编辑过的文件在变更面板显示 `+0 −0`。使用 `-z` 时，重命名记录是
`add\tdel\t\0old\0new\0`；读取端按旧路径记录统计，而状态报告的是新路径。
**规则。** 取第二个路径（`records[i+2]`），跳过两条路径记录，并在 git 集成测试里覆盖“重命名加编辑”的情况。

### P-071：探测的输出管道可能比探测进程活得更久
**证据。** 登录 shell 和 `pi --version` 探测用 `CommandContext` 加 `Output`。
shell 配置或包装脚本启动的后台辅助进程会继承 stdout；`Wait` 会一直等到辅助进程退出，
超过 context 期限。shell 探测又在 `sync.Once` 之后，会话启动和登录都要等它。
**规则。** 每个捕获输出的探测都设置 `cmd.WaitDelay`；子进程正常退出时，把
`exec.ErrWaitDelay` 视为成功。用先执行 `sleep 30 &` 再打印的夹具测试。

### P-072：登录事件可能早于 Start 返回 ID
**现象。** pi 快速失败（输出错误后退出）时，登录对话框只剩空白终端。`Auth.Start` 在返回 ID 前就启动了读取和等待协程，而对话框在拿到 ID 前丢弃所有事件。
**规则。** 对话框打开期间只订阅一次；`startAuth` 进行中缓冲全部事件，返回后只回放该 ID 的事件，退出只处理一次。取消和关闭时清空缓冲（P-014）。

### P-073：固定的 pty 依赖没有 Windows 实现
**现象。** `creack/pty` v1.1.24 在 Windows 上的 `Start` 返回 `ErrUnsupported`，应用内两种登录方式都报 “operation not supported”。
**规则。** Windows 通过 `charmbracelet/x/conpty` 使用 ConPTY（ADR-022），Unix 继续使用 `creack/pty`。以 `auth.Supported()` 为唯一判据：在 Windows 上，只有 kernel32 导出 `CreatePseudoConsole`（Windows 10 1809 及以上）时才为 true。否则 `Auth.Start` 提前返回 `auth.ErrUnsupported`，`Bootstrap.loginSupported` 隐藏登录入口，用户指南给出设置 `PI_CODING_AGENT_DIR` 指向 brandy 档案的终端登录方法。必须在 `conpty.New` 之前检查 `Supported()`：缺少该导出时，它的延迟过程查找会 panic。

### P-074：ConPTY 的输出要等伪控制台关闭后才结束
**证据。** 登录进程退出后 conhost 仍持有输出管道，因此按 Unix 的顺序（先等输出结束再关闭）会等满时限，还可能丢失最后的输出。`conpty.Close` 会关闭它返回的读句柄；Windows 11 24H2 之前，`ClosePseudoConsole` 会阻塞到 conhost 退出，期间必须有人读走输出。进程不是 os/exec 启动的，不能用 `cmd.Wait`。`pi.cmd` 先启动 `cmd.exe`，再由它启动 node：只结束根进程会留下 node，发送 Ctrl+C 会让 `cmd.exe` 询问「终止批处理操作吗(Y/N)?」。
**规则。** 只从输出读句柄的不可继承副本读取，副本在启动进程之前创建；读取协程拥有它，在 `ReadFile` 报告结束或出错后关闭。登录进程退出后，在读取协程继续读取的同时关闭伪控制台，等读取结束或超过排空时限后再报告退出；之后到达的输出丢弃。等待 `CreateProcess` 返回的进程句柄。取消和关闭应用时关闭伪控制台而不是发送 Ctrl+C：conhost 向其控制台进程列表上的进程发送 `CTRL_CLOSE_EVENT`，这是正常退出的一步。真实 pi（node）收到关闭事件就会退出。忽略关闭事件的根进程（包括子进程忽略该事件时的 `cmd.exe`）不会被 conhost 结束：10 秒后根进程仍在，brandy 就对它调用 `TerminateProcess`，退出码为 32767（`killedExitCode`）；排空时限也是 10 秒。排空之后，brandy 结束登录作业中仍在运行的所有控制台进程，这一步才是保证；浏览器等 GUI 进程保持打开（P-090）。关闭应用最长约 20 秒；被结束的进程迟迟不退出时，另加至多 5 秒（`endTreeLimit`）。`Close` 由 `sync.Once` 保护，第二个调用者会等第一个完成；不要在管理器或会话锁内调用。Close 开始后 Write 和 Resize 都会失败。启动进程之前先占用登录槽位，被拒绝的第二次启动就没有需要清理的进程。

### P-075：Tailwind v4 中 `outline-none` 会让 `focus-visible:outline-2` 失效
**证据。** 大部分按钮、复选框、下拉选择、文本框，以及所有工具提示和弹出框的触发按钮，在键盘聚焦时都不显示焦点框。Tailwind 4 把 `outline-none` 编译为 `--tw-outline-style: none; outline-style: none`，把 `focus-visible:outline-2` 编译为 `outline-style: var(--tw-outline-style); outline-width: 2px`，宽度工具类读回的样式仍是 `none`。全局 `:focus-visible` 规则位于 base 层，任何工具类都能覆盖它。
**规则。** 可聚焦控件不加 `outline-none` 或 `outline-hidden`，由全局规则绘制焦点框。只有以其他方式显示焦点的元素才使用它们（以 `data-highlighted` 高亮的弹出项、由边框或容器显示焦点的输入框）。`frontend/src/components/ui/focus-ring.test.ts` 检查共享控件，并拒绝同时包含去除外框（包括 `[button,a]:outline-none` 这类变体前缀之后的去除）和 `focus-visible:outline-*` 或 `focus-visible:ring-*` 的类名字符串，以及任何带透明度（`ring-*/NN`）的 `focus:`、`focus-within:`、`focus-visible:` 阴影。50% 透明度的焦点阴影不能替代：八种色板与明暗组合中有七种低于 3:1。

### P-076：视口断点和 WebKit 容器查询都不考虑界面缩放
**证据。** 在 1000 px 窗口、界面字号 22 时，顶栏右侧按钮组的右边缘到了 1102 px：顶栏只有 356 CSS px 宽，`sm:` 和 `lg:` 的收起规则却仍然生效。界面字号通过 `body` 的 `zoom` 实现，两种引擎的媒体查询都不考虑它。Chrome 按缩放后的 CSS px 计算容器查询和 `rem`。#111 中使用的 Playwright WebKit 按未缩放的宽度计算容器查询（缩放 1.57 时，318 CSS px 宽的容器匹配 `max-width: 550px`，不匹配 `max-width: 400px`），并且与下文的 WebKit 26.0 一样不缩放任何 `rem` 长度，所以以 `rem` 定尺寸的控件在小字号下占用更多 CSS px，在大字号下更少（#111）。`clientWidth` 和 `offsetWidth` 在两种引擎中都是缩放后的 CSS px；WebKit 的 `ResizeObserver` `contentRect` 不是（内边距未缩放），矩形 API 也不一致：`getBoundingClientRect` 在 WebKit 中是缩放后的 CSS px，在 Chrome 中是屏幕 px，而 WebKit 的 `elementFromPoint` 使用屏幕 px。哪些属性中的 `rem` 不随缩放取决于 WebKit 版本。在 macOS 26.6.2 的 WKWebView 中，界面字号 11/14/22 下 `rem` 宽度会缩放（顶栏按钮为 22/28/44 屏幕 px），`rem` 间距却不会：「命令」与右侧面板按钮之间始终是 6 px，设置标签与控件之间始终是 8 px，而 8 CSS px 的间距实测为 6.28/8/12.56（#41）。Playwright WebKit 26.4（Playwright 1.60）能复现这一点，其计算样式还显示边框和轮廓宽度、`outline-offset`、`translate` 和网格轨道尺寸中的 `rem` 同样不缩放；WebKit 26.0（Playwright 1.57）不缩放任何 `rem` 长度，WebKit 27.2（Playwright 1.65）和 Chrome 全部缩放，所以当前的 Playwright WebKit 看不到这个间距缺陷。
**规则。** 缩放界面内按尺寸收起的逻辑，在 `ResizeObserver` 回调里读取元素自身的 `clientWidth`，顶栏就是这样做的；不要为此使用视口断点或容器查询。阈值取自在 Chrome 和 WebKit 中、最小和最大界面字号下实测的宽度。视口单位（`vh`、`vw`）在 body 缩放下两种引擎的换算也不同，而且参照的是窗口而非所在区域；改为参照实测的 `clientHeight`（`--transcript-height`，#44）。`use-width-stage.test.ts` 中的检查除断点外也拒绝视口单位。上述属性中的长度用 CSS px 而不是 `rem` 书写：间距使用 `styles.css` 中的 `--gap-*` 档位，同一个测试拒绝没有档位的间距工具类和 `rem` 间距。

### P-077：读取失败的设置在下次保存时被覆盖
**证据。** `~/.brandy-agent/settings.json` 无法解析或无法读取时，`settings.Open` 返回默认值和错误，下一次 `Store.Update`（打开项目、切换主题、编辑伙伴）就用这些默认值覆盖文件。信任决定和伙伴随之丢失，错误只在「设置 → 诊断」中可见，ADR-012 所说的「永不静默覆盖」并不成立。同一档案上的两个 brandy 进程也会互相覆盖，因为各自保存的是自己内存中的副本。
**规则。** 无法解析的文件，必须先保留其字节（`settings.json.corrupt-<时间>`）再替换；无法读取的文件不得替换。字节要以副本保留：若在替换文件写入前就把损坏的文件移走，修改被拒绝、写入失败或崩溃后路径为空，下次启动会从旧文件初始化设置。应用设置只通过 `Store.Update` 保存，它在每次写入前持有 `settings.json.lock` 重新读取文件。设置版本 8 起，替换用的默认值把伙伴标记为已迁移，所以只存在于损坏副本中的伙伴不会迁移为伙伴文件，仍可在 `settings.json.corrupt-<时间>` 中读到。

### P-078：摘要前缀之后的重命名没有进入会话列表
**证据。** 超过 4 MB 的会话重命名后，会话列表和命令面板搜索仍显示旧标题。pi 把每条 `session_info` 记录追加到文件末尾，而摘要扫描只读取前 4 MB，于是保留前缀内最后一个名称或第一条用户消息。转录读取和 pi 的 `getSessionName` 都能读到新名称。
**规则。** 标题取整个文件中最后一条 `session_info` 记录，与 pi 一致；名称为空表示清除标题。前缀上限只适用于在文件开头写入一次的数据，例如会话头和第一条用户消息。

### P-079：打开中的会话和会话列表使用不同的标题规则
**证据。** store 把显示标题存进 pi 的名称字段：新对话存字面量「New chat」，分支后存「Forked chat」，扩展清除名称或分支丢掉重命名后仍保留上一个名称。打开中的会话显示文件里已经没有的标题，中文界面下还是英文，而关闭后的列表行显示第一条用户消息。
**规则。** pi 的显式名称和显示标题分开保存。标题只由一个辅助函数按列表的规则推导（名称，其次按文件顺序的第一条用户消息，再次是按界面语言的「新对话」），并以 pi 报告的名称为准，名称为空时也一样。

### P-080：以空白为界的 shell 规则漏掉复合命令
**证据。** 提权规则从 `(^|\s)` 开始，强制推送以 `(?=\s|$)` 结束，命令路径片段只在空白之后开始。于是 `rm -rf a;sudo ls`、`$(sudo ls)`、`git push -f;`、`cat<~/.ssh/id_rsa`、`echo x>>/etc/hosts` 既绕过默认权限也绕过自动授权的底线。同一次审查还发现 AI 放行按 grant key（工具加路径或命令）缓存，而判断看的是整个输入，放行会覆盖判断从未见过的调用。
**规则。** shell 单词从空白、`;`、`&`、`|`、`(`、`<`、`>`、反引号或 `$(` 之后开始，并在这些字符、`)` 或引号处结束。反斜杠和盘符片段只在 Windows 上算路径。缓存的判断结果按产生它的输入原样作 key。每种绕过都加进 `approval policy` 表格测试。

### P-081：命令规则读取原始文字，而不是 shell 单词
**证据。** #71：正则规则漏掉了 `\sudo ls`、`"sudo" ls`、`/usr/bin/sudo ls`、`pkexec ls`、`. <(curl …)`、`curl … | python3`、`git -C . push -f` 和 `git push --mirror`，又对 `git push origin feature-fix`（分支名中的 `-f`）和 `git commit -m 'fix: su bug'`（说明中的单词）误报。一个用解析规则替换这些正则的方案经过两轮安全审查，发现了七处回归：main 会询问而解析器不询问的命令（`echo "x; sudo reboot" | sh`、`git log -1 --format=%B | sh`、`git -c alias.p=push p -f`、带值的 push 选项、提前关闭替换的 `case` 模式）。随后对 PR #74 的审查攻破了所有只看复合命令中一部分的证据：`${x:-"}"}" #"` 和回车让注释识别错位；文字绕过执行者黑名单到达 `$SHELL`、`/bin/s?`、`awk '{system($0)}'` 和 `> x.sh && ./x.sh`；按匹配起点认定的 git 证据覆盖了 `git push origin x && git push ${x}-f` 和 `GIT_SSH_COMMAND=… git push`。#75 发现文字命令可以通过自身选项执行文字：`printf -v 'a[$(sudo ls)]' 1` 不询问，而 bash 会执行数组下标中的替换；`rg --hostname-bin <程序>` 会运行程序。还发现 git 接受长选项的唯一前缀，而解析器比较的是完整名称：`git reset --har`、`git clean --for`、`git push --del origin x`、`git push --mir origin` 和 `git -C . restore --staged --work f` 都不询问并真的执行了破坏性操作，`git push --force-w` 丢掉了 `force_push` 底线。对照换成修改后的策略后，它不再对该 PR 改为静默的命令询问，所以从对照推导预期去掉代码的测试会失败。#111：计划模式不带策略的证据直接运行原始模式，所以默认权限会运行的 `grep -rn shutdown src` 在计划模式下被拦截；它的重定向模式漏掉了 `echo x >|f` 和 `echo x >&f`，文件命令模式像 P-080 一样以 `(^|\s)` 为界，漏掉了 `echo $(touch f)`、`/bin/mv a b` 和 `ls|tee f`，计划模式都放行了。#113：`rg --pre <程序>` 本身没有询问，只是没有证据，所以 `rg --pre sh x .` 不询问，它指定的程序也绕过了提权底线（`rg --pre=doas x .`）。#117：Windows 上的 Git Bash 会运行 `rg.exe`、`git.exe`、`SUDO` 和 `npm.cmd`；POSIX 命令名规则精确比较名称，所以 `rg.exe --pre sh`、`git.exe push --force` 和 `rm.exe -rf x` 都不询问。在 `walk` 中折叠命令名又让 `NICE.EXE echo "\sudo ls"` 被当作文字，丢掉了它的提权询问。#118：计划模式建模了命令单词和重定向，却没有建模会写入的选项（`sed --in-place`、`curl -o`、`git config k v`、`python3 -c`）。#119：计划模式只读取 POSIX 命令名，PowerShell cmdlet 及其别名（`Set-Content`、`Remove-Item`、`ni`、`del`、`sc`）可以随意写入，`$null = New-Item d` 又用赋值藏起了命令单词。更早的单词边界修复见 P-080。
**规则。** shell 解析只增加风险；main 的正则规则继续在原始文字上运行。只有整条输入是一个由字面单词组成的简单命令、并有解析器给出的列明种类（message、git）的证据时，才能去掉 main 的询问，并且每一处去掉都列在 `explain().suppressed` 中。不要因为复合命令中的某一部分去掉询问，也不要试图列举所有能运行文字的程序。命令名和 git 选项在拆分后的未加引号单词上匹配；带引号的参数按代码处理，除非它是已知的文字参数。把文字命令的参数当作文字之前，先检查它自身的选项。在黑名单中不要用 `===` 比较 git 长选项：破坏性选项按前缀匹配，允许表保持精确匹配。计划模式用 `planWrites()` 和策略的 message 证据；工作区外路径底线保留原始模式。按 shell 所在平台解析命令名：宿主的平台要传到策略，计划模式也一样。文字参数保持精确名称。接受缩写的程序，其会写入的选项按前缀匹配；放行的选项精确匹配。会运行程序的选项需要自己的询问，不能只靠没有证据。重定向从解析器的运算符读取，不用正则。PowerShell 中带引号的单词是值，从不是参数；cmdlet 的开关只从不带引号的单词读取。只在计划模式中放宽的规则（文字、空设备）放在计划模式的解析（`analyzeShell(…, plan)`）中，从不放进 `explain` 读取的数据；底线保留 `Cmd.writes`。计划模式的解析还有自己的 PowerShell 解析分支：`{…}` 和 `(…)` 是参数单词，其中的命令像替换中的命令一样读取，`walk` 从赋值之后开始（`assignedFrom`）；默认权限解析 PowerShell 时没有这些分支，修改它们后要重新对 main 运行 `policy-diff`，结果必须是 0 处变化。每个用例都加进 `shell word rules` 测试，并保持 `no regression from main` 对照测试通过。`internal/bridge/testdata/policy-<sha>.ts` 从不原地修改。有意去掉或收窄某个询问的 PR，用本 PR 修改后的规则新建对照文件，以该 PR 的 head 提交命名，在同一个 PR 中删除旧文件，并在 PR 描述中列出每一处去掉的询问（命令、旧代码、新代码）；这份清单用 `bun scripts/policy-diff.ts <旧对照> <新策略>` 在 `internal/bridge/testdata/policy-corpus.ts` 的完整语料上生成，审查者逐项对照「只能去掉误报」的规则检查。静默表的预期代码要显式写出，不从对照推导。只增加询问的 PR 保留现有对照文件。

### P-082：错误边界不捕获事件处理函数和 Promise
**证据。** React 错误边界捕获子树渲染、effect 和构造函数中抛出的错误。`onClick` 处理函数里的错误或被拒绝的 Promise 不会到达边界，因此给区域套上边界并不能让其中的操作变安全。区域兜底界面如果丢掉必需的操作，也会让 pi 卡住：审批面板负责回复待处理的扩展请求，没有它 pi 会一直等待。
**规则。** 在事件处理函数和异步代码中捕获错误并在原处显示 toast。全局 `error` 和 `unhandledrejection` 监听只做记录。区域兜底界面保留 pi 或用户依赖的操作（审批面板的兜底界面保留「取消请求」；对话框的兜底界面仍能关闭）。

### P-083：测试按压缺少 `pointerdown` 会让 Base UI 菜单打开两次
**证据。** Base UI 的菜单和选择框在鼠标 `mousedown` 之后的下一个动画帧打开，并忽略同一次按压结尾的 `click`；这个忽略依赖浏览器先发出的 `pointerdown`。测试辅助函数只派发 `mousedown`、`mouseup` 和 `click`，菜单由 `click` 立即打开，那一帧仍在排队。CI 机器较慢时，这一帧在下一步关闭菜单之后才执行，把菜单重新打开，于是后一次按压把它切换为关闭，菜单项查找失败（PR #79，`Composer.test.ts`）。
**规则。** 测试中按压 Base UI 触发器一律使用 `frontend/src/lib/test-press.ts` 的 `pressWithMouse`。它按浏览器的事件顺序派发，并在 `act` 内等待触发器打开所依赖的那一帧，不给后续步骤留下待执行的状态变更。

### P-084：超过扫描上限的 stderr 行让读取停止，pi 随之卡住
**证据。** #98：pi 的 stderr 用上限 1 MiB 的 `bufio.Scanner` 读取。更长的诊断行让 `Scan` 以 `bufio.ErrTooLong` 失败，循环结束，之后再没有代码读这个管道。pi 继续写诊断，管道缓冲区写满，pi 阻塞在 `write(2)`，之后每个 RPC 调用都超时，会话看起来卡死。
**规则。** 不要因为某一行有问题就停止读取子进程的管道。stderr 使用与 stdout 相同的 `readRecords` 分帧，单行上限 64 KiB：更长的行不缓冲、直接跳过，尾部记录标记行 `[diagnostic line too long]`。空白的 stderr 行不进入 200 行的崩溃尾部。由 `TestStderrFloodDoesNotStallPi` 和 `TestStderrTailSkipsOverlongLine` 覆盖。

### P-085：状态事件绕过合并器，抢在最后的增量之前送达
**证据。** #99：`Manager.Start` 让 pi 记录经过合并器排队，却直接发出 `status`（`starting`、`ready`、`exited`）和 `extension-ui` 事件。文本增量要等最多 16 ms 的合并周期，而 `exited` 立即发出，于是运行中途崩溃后，渲染进程先收到 `exited`，再收到最后的文本。聊天 store 收到 `text` 事件会设置 `streaming: true`，崩溃的会话因此又显示为生成中。审批请求同样可能出现在它之前的文本前面。
**规则。** 每个 manager 只有一条有序的投递路径：所有事件都经过 `coalescer.Push`。非记录事件是刷新点：先发出待合并的增量，再原样发出该事件。不要再加第二条直接发出的路径。由 `TestMidStreamExitReportsInOrder` 和 `TestCoalescerFlushesBeforeStatus` 覆盖。

### P-086：只调用 `SetLocale` 而不调用 `SetLanguages`，应用仍是英文
**证据。** brandy 调用了 `mygo.App.SetLocale("zh-Hans")`，却从未调用 `SetLanguages`，也没有注册 mygo 语言目录，mygo 因此认为应用只有英文，`App.Locale()` 始终是 `en`。即使选择了中文，更新器窗口和页面的 `mygo-runtime` `locale()` 仍是英文。另外，`App.tsx` 在 `setBoot` 之后的 effect 里才应用保存的语言，启动画面和第一帧启动后的界面都以英文绘制。
**规则。** 在第一次 `SetLocale` 之前用 `mygo.App.SetLanguages` 声明页面支持的语言。在首次渲染之前应用语言：`renderRoot` 读取外壳的 `locale()`，`load()` 在 `setBoot` 之前调用 `setLocale`，不要放在 effect 里。旧版 brandy 把语言值 `system` 视为无效，下次保存时写入 `en`，所以降级会丢失「跟随系统」的选择。

### P-087：启动失败时有时报告 `exited`，有时不报告
**证据。** #15：`Start` 的失败路径先关闭 pi，再移除会话。`wait()` 在执行退出回调之前就关闭了 `done`，于是 `Start` 的移除和回调的移除相互竞争，启动失败或被取消时，渲染进程大约一半的运行会收到 `exited`。
**规则。** 先移除会话，再关闭进程，与 `Close` 和 `closeFile` 一致，这样启动失败永远不会报告 `exited`；错误由 `Start` 自己返回。由 `TestStartFailsWhenPiNeverAnswers` 和 `TestAbortDuringStart` 固定。

### P-088：写入途中取消调用会杀掉正常的 pi
**证据。** #108：`write` 把上下文的任何结束都当作写入阻塞，调用方在帧写入途中取消时，pi 被杀，会话报告 `exited`。表现为 `TestAbortDuringStart` 的「cancel」用例偶发失败（#15）：取消恰好遇上 `get_state` 的写入。
**规则。** 只有到命令期限仍未写完的帧才算阻塞。调用方取消时返回其原因，帧留在写入槽后继续写入；pi 照常执行这条命令，其响应被丢弃。阻塞检查是挂在写入自身期限上的一次性定时器，所以取消后仍然有效。由 `TestCancelMidWriteKeepsPiRunning`、`TestQueuedWriteHonorsItsOwnDeadline` 和 `TestStalledWriteClosesSessionAtItsDeadline` 固定。

### P-089：Go 和 JavaScript 修剪的字符不同
**证据。** pi 用 JavaScript 的 `trim()` 修剪伙伴文件的正文，它去掉 U+FEFF、保留 U+0085；Go 的 `strings.TrimSpace` 正好相反。基于 `TrimSpace` 的 Go 读取器对同一个文件得到的角色提示词与 bridge 不同，按 UTF-8 rune 检查的提示词长度也与按 UTF-16 单元计数的不同。
**规则。** `companions.Split` 用 `jsTrim`（JavaScript 的空白和行终止符集合）修剪，两侧都按码点计数。`internal/companions/testdata/split` 中的共用语料同时由 Go 测试和 `bridge.test.ts` 读取；发现新的边界情况就在那里加一个用例，并让该目录不受格式化和换行转换影响（`.gitattributes`、`vite.config.ts`）。

### P-090：关闭 ConPTY 会漏掉不在 conhost 列表上的控制台进程
**证据。** #115，CI 运行 46969528345：`cancel through pi.cmd` 在 15.06 秒后报告退出码 0xC000013A（`STATUS_CONTROL_C_EXIT`），而不是约 10 秒时的 32767；它那个忽略关闭事件的控制台子进程仍在运行。40 次通过的运行中，160 个取消或关闭应用用例里有 7 个在约 5 秒而不是约 10 秒时结束了根进程，就像 conhost 要关闭的列表里少了一个进程。brandy 过去只依赖 conhost：它只向控制台进程列表上的进程发送 `CTRL_CLOSE_EVENT`，并结束忽略该事件的进程。没有控制台启动的控制台进程（`DETACHED_PROCESS`、node 的 `detached: true`）或有自己隐藏控制台的进程从不进入该列表，取消后总会残留。控制台客户端在自身启动期间、父进程的 `CreateProcess` 返回之后才连接控制台。#127 表明在 conhost 开始关闭之后才连接的子进程会残留：以挂起状态创建、由夹具自己的关闭事件恢复的子进程在 78 个用例中全部运行并残留，每次都在约 15 秒后报告 0xC000013A，与运行 46969528345 的特征相同。运行 46969528345 中的子进程是否因负载而迟到连接，仍是假设。其他解释：子进程启动期间关闭事件没有送达或被跳过；或关闭事件早于子进程的 `signal.Notify` 到达，Go 的默认处理让它立即退出，这能解释约 5 秒的运行，但解释不了残留。修复不依赖哪种解释成立。
**规则。** 登录进程在创建时就加入作业（brandy 自己调用 `CreateProcess`，在伪控制台属性旁加上 `PROC_THREAD_ATTRIBUTE_JOB_LIST`）；加入失败则登录不启动。作业允许脱离（`JOB_OBJECT_LIMIT_BREAKAWAY_OK`），不设关闭即结束，关闭作业句柄不会结束任何进程。取消或关闭应用后、排空结束时，`finish(true)` 结束作业中仍在运行的所有控制台子系统进程：列出作业中的进程，确认每个进程仍在作业中（`IsProcessInJob`），跳过 PE 子系统为 GUI 的映像，以 `killedExitCode` 结束其余进程，在 `endTreeLimit` 内等待它们的句柄。它按进程 ID 加创建时间（ID 可能被复用）记住处理过的每个进程，只要列表中出现尚未处理的进程就再查一轮：进程可能先启动子进程，再在被结束之前自行退出（`cmd /c start`）。至多 8 轮，超过则报告错误。已退出的进程和作为 GUI 跳过的进程都算已处理，不占轮次。读不到映像的进程也会被结束：作业里只有登录启动的进程。无法打开的进程，只有之后仍在作业中才报告；它的 ID 可能已被无关进程复用。正常退出不结束任何进程。后果：登录打开的浏览器之后启动的控制台进程也在作业中，取消时会被结束；brandy 自身崩溃时作业句柄随之关闭，进程照旧继续运行，与引入作业之前相同。测试用 `DETACHED_PROCESS` 辅助进程，以及以 `CREATE_SUSPENDED` 创建、在夹具自己收到关闭事件时才恢复的子进程重现这些情形，不用 sleep；迟到用例接受两种结果（子进程运行，或启动失败），它强制迟到连接，不能确定地重现运行 46969528345 中的调度竞争。

### P-091：在 macOS 上，Ctrl+字母是文本编辑键，不是应用快捷键
**证据。** #29：窗口按键处理把 `metaKey || ctrlKey` 当作 Mod。在 macOS 的输入框里按 Ctrl+B 会切换侧边栏，Ctrl+F 和 Ctrl+K 也被占用，而 WebKit 输入框用 Ctrl+B、F、K、N、O、T 做 Cocoa 文本编辑。处理函数也不检查 Alt，所以 AltGr（Windows 上的 Ctrl+Alt）可能触发快捷键。
**规则。** 所有应用快捷键都用 `frontend/src/lib/platform.ts` 的 `matchesShortcut(e, spec)` 匹配，spec 与 `formatShortcut` 显示的相同。Mod 在 macOS 上是 Command，在 Windows 和 Linux 上是 Ctrl，与原生菜单的 `CmdOrCtrl` 一致；每个修饰键都必须完全匹配。窗口快捷键来自 `frontend/src/app/commands.ts` 中按菜单命令索引的命令表；命令面板的提示读取这张表，`commands.test.ts` 把它与 `menu.go` 核对。

### P-092：Base UI 对话框中的 `autoFocus` 会破坏焦点返回
**证据。** #29：从输入框打开的命令面板（用 ⌘K 打开）和模型选择器，按 Esc 后焦点落到 `body`，而会话树和设置会把焦点还给打开它们的控件。React 在 `autoFocus` 输入框挂载时就聚焦它，早于 Base UI 焦点管理器记录要返回的元素，于是管理器记录的是这个输入框，而它随对话框一起卸载了。
**规则。** 用 `DialogSurface` 的 `initialFocus={ref}` 聚焦对话框的第一个输入框（先例：`CompanionDialog`），不要用 `autoFocus`。`components/dialog-focus-return.test.ts` 拒绝在渲染 `DialogSurface` 的文件中使用 `autoFocus`，并检查从输入框打开的每个对话框在按 Esc 后把焦点还给输入框。

### P-093：自动补全的扁平项目列表与分组后的行顺序不一致
**证据。** #29：命令面板按分组首次出现的顺序分组显示各行，而操作是交错传入的（会话、工作区、会话……）。把这个扁平列表作为 `items` 传给 Base UI Autocomplete 时，高亮按源顺序移动，于是下键会在分组之间来回跳，Enter 可能执行用户没有停在上面的行；把分组换成扁平列表后，`CommandPalette.test.ts` 正是这样失败的。
**规则。** 把分组本身（带 `items` 数组的对象）作为 `items` 和 `filteredItems` 传入，并用 `Autocomplete.Group` 和 `Autocomplete.Collection` 渲染。这样键盘顺序就是显示顺序，每个分组以它的 `GroupLabel` 命名。

### P-094：树的项包含子项，焦点环要画在它自己的行上
**证据。** #29：侧边栏树中，项目 `treeitem` 包含对话的 `role="group"`。所以项上的全局 `:focus-visible` 轮廓会把项目连同其下所有对话一起框住。改成树之前，行内的控件（展开按钮、垃圾桶按钮）是各自独立的 Tab 停靠点，有自己的名称（「展开项目」「删除 …」），每行两个。#16：axe 检查随后发现，项目项的可见文本是整组对话，名称不可能包含它（WCAG 2.5.3，见 P-097）。
**规则。** 项目项就是它自己的行（`treeitem` 上带 `data-tree-row`），用 `aria-owns` 拥有它的对话组；对话组（或「还没有对话」的 `div`）是这一行的兄弟节点，放在 `role="presentation"` 的列表项里。树和它的项之间只要有一个元素不是 treeitem、group、role `presentation`（WebKit 不认 `none`），也不是没有 role 的 `div` 或 `span`，WebKit（`isValidTree`）就把整棵树当作普通元素，VoiceOver 随之失去这棵树。对话项包含自己的 `data-tree-row`。两种情况下 `styles.css` 都把焦点环画在行上。用 `aria-labelledby` 为每一项命名：项目用标题，对话用标题加其后的元信息。项内的控件设为 `tabIndex={-1}` 和 `aria-hidden`，它们的操作改由项上的按键完成（左右键展开收起，Delete 删除）。`Sidebar.test.ts` 检查名称、被拥有的组、WebKit 对树内元素的规则、唯一的 Tab 停靠点和这些按键。

### P-095：持有焦点的虚拟列表行必须保持挂载
**证据。** #29：会话记录只渲染可见区域附近的行。焦点在某条消息的「复制」或「从这里分叉」按钮上时，用键盘或滚轮滚动列表会让这一行移出窗口，虚拟列表卸载它，焦点落回 `body`。去掉范围提取函数后，`SessionTranscript.test.ts` 中的「keeps a focused message mounted when it scrolls out of the window」就会这样失败。
**规则。** 会话记录给虚拟列表传入 `rangeExtractor`，把持有焦点的行加入窗口。它在 `focusin` 时把该行的序号和条目 id 记在 ref 中（不按行订阅，也不额外渲染），焦点离开列表时清除。序号只是提示：行发生位移时（独立的结果行并入其调用），提取函数按 id 找到该行。同一测试限定挂载的行数为窗口加这一行。

### P-096：ResizeObserver 循环提示不是界面错误
**证据。** #16：浏览器冒烟在 mock 回复流式输出时，部分运行记录了 `[ui-error:window] ResizeObserver loop completed with undelivered notifications.`。浏览器把 ResizeObserver 通知推迟到下一帧时，会触发这个 `error` 事件，其 `error === null`，并没有任何代码抛错。`installGlobalErrorHandlers` 把它当作普通错误记录，于是它出现在控制台和「复制详情」的「最近的界面错误」里。流式输出期间跟踪 `data-layout-stage`、`data-topbar-stage` 和 `data-composer-stage`，没有出现阶段来回切换，所以不是布局反馈循环。
**规则。** 窗口 `error` 处理函数只在 `event.error` 为空、且消息恰好是 `ResizeObserver loop completed with undelivered notifications.` 或 `ResizeObserver loop limit exceeded` 时跳过事件。其他消息，或带有错误对象的同一消息，照常记录。`root.test.ts` 检查这两条提示、一条相近的消息和一个真实错误。如果某个阶段属性真的来回切换，就修那个循环，不要放宽过滤条件。

### P-097：控件的名称必须包含它的可见文本
**证据。** #16：axe（`label-content-name-mismatch`，WCAG 2.5.3 名称包含标签）在起始页标出六个控件：伙伴按钮（`aria-label="New chat with …"`，而按钮上显示的是名称和描述）、项目和对话树项（按标题命名，显示的却更多）、输入框的上下文按钮（名称是「正在读取用量」，显示的是「0%」）。语音输入用户说出看到的文字，却匹配不到任何名称。axe 还会把相邻元素的文本不加空格地拼在一起，`<span>Code reviewer</span><span>Reviews diffs</span>` 会读成 `Code reviewerReviews diffs`，即使名称包含两部分也会失败；头像的首字母也算可见文本。
**规则。** 用 `aria-label` 或 `aria-labelledby` 取代控件内容时，名称要包含控件显示的全部内容，并以它的标签开头：上下文按钮的名称以百分比开头，对话项用标题加元信息命名。组成名称的文本元素之间放一个空格（`{" "}`）；flex 和 block 布局会忽略它。头像首字母这类装饰性文字用生成内容显示（`data-initial` 加 `before:content-[attr(data-initial)]`），不作为页面文本。动作放进描述而不是名称（伙伴按钮的「新对话」）。浏览器冒烟会对起始页运行 axe（`bun run test:smoke`）。

### P-098：Go 测试夹具假定了 Unix 宿主的目录布局
**证据。** 第一次 `windows-go` 运行（#12，CI 运行 47030108248）有 60 个测试失败，而它们测的功能在 Windows 上可用。JSON 夹具直接拼接路径，路径中的反斜杠成了非法转义，会话文件因此没有 `cwd`。信任、MCP 和 pi 配置的夹具把 `t.TempDir` 路径存为决定的键，而 brandy 会把工作区规范化，runner 的临时目录又是 8.3 短名（`RUNNER~1`）；同样的测试在 macOS 上（`/var` 链接到 `/private/var`）和 `TMPDIR` 为符号链接的 Linux 上也会失败。在 Windows 上设置 `HOME` 不会改变 `os.UserHomeDir`。agent 测试在管理器之后才创建 pi 的工作目录，目录的清理先于停止 pi 运行，而 Windows 拒绝删除正在运行的进程的工作目录。Git 集成测试读到 Git for Windows 系统配置中的 `core.autocrlf`，得到 `one\r\n`。Git 输出的路径使用正斜杠。
**规则。** 写入 JSON 的路径用 `ostest.JSONPath`。夹具会存储或比较工作区路径的包在 `TestMain` 中调用 `ostest.UseCanonicalTempDir`。用 `ostest.SetHome` 设置主目录。子进程的工作目录要在停止该进程的清理之前创建，或通过 `agent` 的 `workDir` 这类辅助函数创建。Git 夹具使用隔离的配置。比较路径前先 `filepath.FromSlash` 或 `ToSlash`。

### P-099：Windows 上正在删除的锁目录会让 Mkdir 失败
**证据。** CI 运行 47030108248：`TestWithLockExcludes` 失败，报 `mkdir …\settings.json.lock: Access is denied.`。八个写入者轮流取锁；Windows 在最后一个句柄关闭之前保留已删除的目录，在此期间创建同名目录的 `Mkdir` 失败，错误是 `ERROR_ACCESS_DENIED` 而不是 `ERROR_ALREADY_EXISTS`。`WithLock` 直接返回该错误而不等待，所以 brandy 或 pi 的写入碰上另一方释放锁时会失败。
**规则。** 在 Windows 上，`WithLock` 把 `Mkdir` 返回的 `ERROR_ACCESS_DENIED` 当作可能正在释放的锁，像对待被占用的锁一样等待。等待结束时仍被拒绝，就返回该错误，真正的权限问题不会被报告成锁被占用。

### P-100：内联的 Streamdown 选项会让每个代码块重新高亮
**证据。** #140：`Markdown.tsx` 传入 `shikiTheme={["github-light", "github-dark"]}`，每次渲染都是一个新数组。Streamdown 把选项放进一个 context 值，其 `useMemo` 依赖包含每个选项；每个高亮代码块（`HighlightedCodeBlockBody`）的 effect 依赖也包含 `shikiTheme`。所以流式回复每更新一次，所有已结束的代码块都重新高亮，并重新提交全部 token span，Streamdown 自己的分块缓存因此失效。在生产构建中，每次更新的耗时随已结束代码块的数量增长：1 万字符时 9.4 ms，4 万字符时 19.4 ms（超过一帧的 16 ms）；主题稳定后分别是 4.7 ms 和 8.5 ms（`testing.zh.md`「已记录的测量」）。`translations` 不是原因：Streamdown 用 `JSON.stringify` 比较它，而不是比较对象是否相同。
**规则。** 传给 `Streamdown` 的只能是模块级或经过 memo 的值；不要在渲染时为它创建数组、对象或函数。`components/Markdown.test.ts` 检查每个 prop 在相邻两次更新间是同一对象，并检查已结束的代码块不再重新高亮。开发服务器上的冒烟测试在 mock 回复上花的 5–7 s 来自开发版 React 和外围应用，不是 Markdown（同一回复在生产构建中只需 2.5 s）：先测生产构建，再断定流式输出的开销是真实的（P-030）。

### P-101：启用的备份特权会越过拒绝项读取文件
**证据。** #12，CI 运行 47083284556：在 `windows-latest` 上，设置文件上拒绝 `FILE_READ_DATA` 的访问控制项没有挡住 `os.ReadFile`，而目录上同类拒绝 `FILE_ADD_FILE` 的项挡住了 `os.CreateTemp`。Go 以读方式打开文件时带 `FILE_FLAG_BACKUP_SEMANTICS`（为了也能打开目录），runner 的提权进程启用了 `SeBackupPrivilege`，它不看访问控制列表就授予读权限。以写方式打开时不带这个标志。
**规则。** 对提权的 Windows 进程必须成立的访问检查，不能只靠一条读取拒绝项。`permtest` 在收回访问期间关闭进程令牌中的备份特权，并在恢复时重新打开。

### P-102：pi 的 export_html 返回相对其工作目录的文件名
**证据。** #147，以及 #21 的真实 pi 测试（它自己拼接了工作目录）：pi 1.6.0–1.7.0 的 `exportSessionToHtml` 在没有 `outputPath` 时用裸文件名写入 `pi-session-<id>.html`，并返回这个文件名。文件落在 pi 进程的工作目录中，而不是会话文件旁边；pi 的 JSDoc 却写着「defaults to session directory」，它的 RPC 文档示例也是绝对路径（只针对调用方传入的 `outputPath`）。brandy 曾在「会话已导出」提示中直接显示这个裸文件名。
**规则。** `Manager.exportHtml` 以 `SessionInfo.Cwd`（pi 进程的工作目录）解析 pi 的返回值，已是绝对路径的结果保持不变；不要直接显示或打开 pi 原始的导出路径。pi 运行期间项目文件夹被移动时，拼出的路径会失效；这种情况不处理。

### P-103：大命令的编码耗掉了 pi 的期限
**证据。** #148：CPU 负载下，`TestStalledWriteClosesSessionAtItsDeadline` 报 `pi prompt timed out after 300ms`，而不是写入阻塞（同一核上四个忙循环时 200 次失败 162 次，十六个时 200 次全部失败）。`process.call` 先开始命令期限，`write` 再在期限内编码 2 MiB 的帧；在 `-race` 下编码在空闲核上耗时 54–63 ms，负载下 270–378 ms，帧因此从未发出。`Manager.call` 和 `session.fetchState` 还在 `process.call` 之前设置了同样长的外层期限，较早的期限生效，所以在应用中，繁忙机器上的大提示词在 pi 收到任何字节之前就耗掉了 pi 的一部分预算。另外，阻塞定时器先于调用方期限杀掉 pi 时，写协程的断管错误可能以 `write pi command: write |1: broken pipe` 交给调用方，而退出报告写的是写入阻塞。
**规则。** 命令期限在帧编码完成后才开始：它衡量 pi，不衡量 brandy 的 CPU。`process.call` 先编码帧，再按 `_timeout` 开始期限；`Manager.call` 和 `fetchState` 只通过 `_timeout` 传递时长，不设自己的期限。期限的原因写明命令并包装 `context.DeadlineExceeded`（`pi prompt timed out after 2m0s: context deadline exceeded`）。pi 因写入阻塞被杀后失败的写入报告 `errInputStalled`，调用方的错误和退出报告都写明写入阻塞；完整写出的帧仍然成功。由 `TestCommandDeadlineStartsAfterEncoding`、`TestManagerCommandDeadlineStartsAfterEncoding` 和 `TestStallKillReportsStallToWriter` 固定。

### P-104：工具调用参数增量绕过了 coalescer
**证据。** #23：coalescer 只合并 `text_delta` 和 `thinking_delta`；`toolcall_delta` 走直接转发分支，1000 个参数 token 变成 1000 个 IPC 事件，每个还会 flush 待处理文本。页面上 `reduceEvent` 为每一个都新建实时消息，尽管它并不显示参数，所以流式写出整个文件的 `write` 或 `edit` 调用每个 token 都会重新渲染对话。没有任何代码读取 `toolcall_delta`。
**规则。** 每种逐 token 的 `message_update` 子类型要么在 coalescer 中合并，要么根本不转发。合并后的工具调用增量保持 pi 的 `message_update` 形状，带上最后一个顶层 `usage`（pi 没有发送时省略，不写成 `null`）；pi 在每次更新中都以对象发送 `usage`。页面在事件没有改变任何内容时不更新 store，并按字段比较用量，因为 `normalizeUsage` 每次都返回新对象。由 `TestCoalescerMergesToolcallDeltas`、`TestCoalescerToolcallUsageNeverNull`、`TestAutoTitleRealPi` 中的用量检查，以及 chat store 测试「does not notify for a tool-call delta that changes nothing it shows」固定。

### P-105：被取代的面板搜索仍在解码每个会话
**证据。** #22：一个工作区中有 150 个约 1.8 MB 的会话时，在 2 vCPU 的开发主机上，一次没有匹配的面板查询耗时 4.9–5.7 s（有负载时 6.7–16.8 s），其中 85% 花在 `encoding/json` 上，每行被解码三到四次。`Sessions.Search` 不接收上下文，页面也不传信号，所以每次防抖后的按键（180 ms）都会启动新的完整扫描，被取代的扫描则一直跑完。
**规则。** 交互式查询接收调用的上下文；新的查询、关闭的界面或另一个工作区取代它时，由页面中止它（`.with({ signal })`，与 `PiConfig.listModels` 相同）。读取文件的循环在每次读取之前检查上下文，并限制单次读取的大小（`Search` 中为 64 KB）。解码 JSON 之前先过滤原始字节，并且不能让过滤拒绝真实的匹配：转小写写入单独的缓冲区，解码原始字节；查询含 JSON 会转义的字符（`"`、`\`、控制字符）或 U+FFFD 时不做过滤；会话中有其他字符的真实转义时直接解码；处理 ASCII 之外转小写后落入 ASCII 的字符（U+212A、U+0130）。由 `TestSearchStopsReadingAfterCancel`、`TestSearchPrefilterNeverRejectsAMatch` 和 `TestSearchDecodesOnlyCandidateSessions` 固定。

### P-106：超大会话显示的是开头
**证据。** #22：显示读取从 JSONL 开头开始，到 128 MB 停止，所以 200 MB 的会话显示的是最早的消息并附一条提示，永远看不到最新的消息。在 2 vCPU 的开发主机上它读取了 1.55 s，内存峰值 945 MB，向页面发送了 129 MB 的 JSON。
**规则。** 从末尾按页读取只追加的日志，第一页按条目数和字节数设上限，而不是按文件大小。指向文件的游标保存偏移、该偏移处的 id 和会话头 id；使用前三者都要检查，并确认偏移位于行首。跳过没有换行结尾的最后一行。页面从整个历史推导的内容（上下文构成、待办）随第一页发送；只覆盖已加载条目的视图要说明这一点。由 `TestFirstPageReadsSameBytesForAnyHistoryLength`、`TestPagesConcatenateToActiveBranch` 和 `TestReadEarlierAfterRewrite` 固定。

### P-107：下载后 Markdown 工具栏可能隐藏
**证据。** #219：Chrome 冒烟测试偶尔在 Mermaid MMD 文件下载成功后失败。下载菜单关闭时，工具栏失去悬停和焦点，图表 SVG 拦截了全屏点击。
**规则。** 下载菜单关闭后，显式将鼠标悬停在图表上，等待工具栏计算后的 `opacity` 达到 `1`，再正常点击全屏按钮。保留下载和全屏断言；不得强制点击、固定等待或重试测试。

### P-108：mygo 0.10 中，调用带取消信号时通道一创建就是关闭的
**证据。** #288：在 macOS 窗口中试听失败，PCM 和 MP3 都报 `CallError: mygo: channel closed`，而语音服务返回了 200。`api.speak` 用 `PiConfig.speak.with({ signal })` 并传入 `Channel`。在 mygo 0.10.0 中，带信号的调用会得到一个由页面 context 派生的 context（`ipc.go`），而 `newChannel`（`channel.go`）把任何不是页面自身的 context 都当作页面已导航离开，于是通道一开始就是关闭的，第一次 `Send` 就失败。mygo 0.11 把页面的 context 与调用的 context 分开保存，并为这一组合加了测试（`TestChannelsOfACancelableCall`）；修复试听的同一改动把 mygo 升级到了 0.11.1。单元测试模拟了 IPC 边界，浏览器预览没有 bridge，所以只有桌面窗口能暴露这个问题。
**规则。** 通过 `*mygo.Channel` 流式返回、并用信号取消的方法需要 mygo 0.11 或更高版本。每个新的通道方法都要在桌面窗口中验证后才算完成：本仓库没有任何测试经过 bridge。

### P-109：每个代码块上的 `:has()` 判断让整条流式回复重新计算样式
**证据。** #301：在 Chrome 的生产构建中，一条每节带一个代码块、长 10k 字符的流式回复，在 17 秒的流式输出里有 7.6–10.8 秒花在样式重算上，显示的文本每变化一次约 9 ms，帧率降到每秒 30 帧。`styles.css` 中代码块和 Mermaid 工具栏的规则（#202）用 `:has(> div > :is(...-actions))` 判断，悬停规则还在同一主体上加了 `:not(:hover, :focus-within)`。去掉这八条规则后，样式重算只需 0.8–1.0 秒，帧率保持每秒 60 帧；改用结构选择器后，每个代码块、图表和表格的计算样式与盒子都与原来相同。表格规则的 `:has(> :first-child + div > table)` 没有可测的开销。
**规则。** 不要在流式 Markdown 中重复出现的元素或其祖先上使用 `:has()`（以及 Tailwind 的 `has-*`、`group-has-*`）。改用 Streamdown 的元素顺序或 data 属性；浏览器冒烟检查每个代码块和图表的子元素依次为标题、操作栏和正文（`blockLayouts`），升级改变这个顺序时会在那里失败。修改 Markdown CSS 时，用脚本驱动的流式输出比较改动前后 CDP `Performance.getMetrics` 的 `RecalcStyleDuration`（`testing.md`「已记录的测量」）。

### P-110：流式输出期间，延后的 Markdown 渲染被饿死
**证据。** #301：`Markdown` 渲染 `useDeferredValue(text)`。每批增量（Go 合并器最多每 16 ms 一批）都是该行的紧急更新，而 React 会从头重新开始被打断的延后渲染。一次延后渲染接近一帧后，就很少能完成：在流式输出 4 万字符回复的生产构建中，显示的文字在一次运行中停住 4.4 秒，另一次停住 44 秒，然后跳出一大段；在统计 React 提交的开发构建中，216 批增量只让文字变化了 7 次。
**规则。** 不要延后一个会被下一次流式更新打断的渲染。流式文本由逐帧循环显示，每帧最多同步渲染一次（`lib/stream-reveal.ts`，ADR-036），渲染变慢时降低的是帧率，文字不会停住。

### P-111：加载更早的一页后，滚动补偿按估计高度计算
**证据。** #322：在会话中部加载更早的一页后，视图向下滑过一到两轮（Chrome，dev:web：`scrollTop` 从 366 变为 2221，顶部那一行从 "Earlier answer 3.2" 变为 "Earlier answer 3.3"）。原来由一个 layout effect 用 `virtualizer.scrollToOffset` 按原第一行移动的距离调整偏移。此时虚拟列表已经按旧偏移选好了要渲染的行，而它保存的偏移要等滚动事件读回这次写入才会更新；在此之前，行的实际高度与估计不同时它不做自己的补偿，于是视图上方的新行从 120 px 缩到实际高度，内容在视图下向上滑动。过时的偏移还让渲染窗口停在第一行，接着加载下一页、再下一页（滚到顶部一次就加载了所有页）。
减少动态效果下视图仍移动约一页：`styles.css` 中的规则给每个元素的所有属性加上 0.01ms 过渡，列表高度和行的位置晚一帧才生效，锚定写入的滚动位置被限制在旧高度内（写入 `scrollTop` 1963，实际为 1770，一帧后列表才从 2546 px 增高到 4251 px）。去掉这些过渡后，流式输出期间加载了更早的一页时，回复结束时 10 次中有 3 次丢失跟随：列表变矮（3162 px），布局把偏移限制到较低的底部，而在这次限制的滚动事件到达之前列表又变高（3307 px），`bindTranscriptViewport` 用新的底部比较被限制的偏移，把它当成读者向上滚动。0.01ms 的过渡曾掩盖了这个竞争。
**规则。** 在某行上方插入行时，用虚拟列表的锚定（`anchorTo: "end"`）保持该行位置：它在选择要渲染的行之前就移动偏移；不要在渲染之后再写滚动位置。`anchorTo: "end"` 还会在视图位于末尾时每次尺寸变化都钉住底部，把跟随滑动变成跳动；`scrollEndThreshold: -1` 关闭这一行为（去掉它时浏览器冒烟「glides to new lines of a streaming reply while following it」失败）。列表和行带 `transition-none`，任何过渡都不会推迟它们的高度和位置。转录区在每次提交后读取偏移（`contentChanged()`），这样限制发生时就以它被限制到的底部来判断，列表还来不及再变高。滚动容器设置 `overflow-anchor: none`：Chrome 的原生滚动锚定也会在行内内容变化时移动偏移，绕过跟随逻辑和虚拟列表；流式输出期间加载了更早一页时，30 次中有 3 次丢失跟随，关闭原生锚定后 30 次中 0 次；不加载更早一页时，main 40 次中 2 次丢失跟随，现在 30 次中 0 次。代价：跨越视图顶部的那一行里，位于视图上方的内容变高（例如在那里展开 Thinking）时，视图中的内容会下移，因为虚拟列表只补偿完全位于视图上方的行。测试锚定需要行高与 `estimateSize` 不同的行；高度相同时估计就是测量结果，任何补偿都能通过。也要在减少动态效果下运行。

### P-112：等锁的时限被 brandy 自己的写入用完
**证据。** CI 运行 53084671817：`TestConcurrentProviderSavesKeepAll` 在 Windows 上 2.21 秒后失败，报 `models.json: file is in use by another process; try again`。同一进程里的十次保存轮询同一个锁目录，原本留给其他进程写入的 2 秒也算上了 brandy 自己各次保存的排队时间。四个写入者各自持锁超过等待时限，就能每次复现这个错误。另外，删除锁目录失败时原先被忽略，锁会一直留到过期（30 秒）；CI 日志看不出这次运行是否发生了这种情况。
**规则。** 同一进程内的写入者先按锁路径在互斥锁上排队，再取锁目录；等待时限和 `ErrLocked` 针对其他进程（以及删不掉的锁目录）。释放时如果删除被拒绝，会在短时间内重试。其他进程占着锁时，排队的写入者依次各等 2 秒。`WithLock` 中运行的函数不能再次锁同一路径；持锁者需要调用主线程时，主线程不能等这把锁。
