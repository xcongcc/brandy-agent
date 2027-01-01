# 功能实现

[English](features.md) | 简体中文

本页把每个用户功能对应到代码路径、数据来源和测试。修改功能前先读本页。

## 会话启动与恢复

`Agent.Start` 验证工作目录，启动 `pi --mode rpc`，等待 `get_state`。

- 新会话用生成的 app id 作为 `--session-id`。
- 恢复会话使用 `--session <path>`，同时分配新的 app id。
- 项目信任后才加入 `--approve`。
- bridge 通过 `-e <bridge>` 加载；Start 先写出它，并在 `ready` 之前要求它的握手（见 [bridge 握手](architecture.zh.md#bridge-握手)）。
- `fetchState` 填充模型、会话文件、会话名和运行状态。

manager 把 app id 映射到进程。进程持有 stdin、stdout、stderr、等待中的调用和 stderr 尾部。

`onExit` 从 map 删除会话，并发送带退出原因和 stderr 尾部的 `status: exited` 事件。等待中的调用若已收到 pi 退出前写出的响应，就拿到该响应；没有响应的调用收到退出错误。退出顺序和写入期限见[架构](architecture.zh.md#rpc-帧)。

测试：`internal/agent/manager_integration_test.go`（可选真实 pi）、`internal/agent/coalesce_test.go`、`internal/agent/process_test.go`、`internal/agent/process_io_test.go`。

## 对话树与删除

`Sidebar` 以可展开的树节点显示项目。每个节点以紧凑的单行列表显示该项目的活动会话和最近会话，有关联伙伴的行会显示伙伴头像。对话行有垃圾桶图标，用于删除单个对话；用键盘时，在聚焦的对话上按 Delete 或 Backspace 效果相同。「选择对话」把行变为复选框，并显示批量删除操作。

侧边栏搜索匹配项目名、项目路径和对话标题。项目名匹配时显示该项目全部对话；只有对话匹配时显示该项目和匹配的对话。`useProjectSessions` 并行读取每个最近项目及所选项目最多 20 个会话。最近项目列表、所选项目或已打开会话的路径变化时触发刷新。刷新回调保持稳定，即使在异步操作结束后调用，也读取最近一次 React 提交的项目参数。只有最新一次刷新可以更新列表，即使此次刷新没有项目。

`app/AppDialogs.tsx` 为所有目标路径打开一个确认框。`deleteSessionFiles`（`app/use-session-actions.ts`）用 `Agent.Close` 关闭每个活动会话，再调用 `Sessions.Delete` 删除文件。`Sessions.Delete` 把文件移到系统废纸篓；项目文件不受影响。

测试：`frontend/src/store/chat.test.ts` 覆盖启动中关闭；删除复用现有会话服务。

## 自动生成会话标题

新会话第一次运行结束后，bridge 用会话的模型生成标题（`internal/bridge/bridge.ts` 的 `startTitle` 和 `callModelOnce`，见[一次性模型调用](architecture.zh.md#一次性模型调用)）。标题通过 `pi.setSessionName` 写入，现有的 `session_info_changed` 路径（`internal/agent/manager.go` 和 `frontend/src/store/chat.ts`）负责显示，关闭的会话从文件读取。除设置外，Go 和前端没有标题相关代码。

设置是 `settings.AutoTitle`（版本 6，默认开启），在「设置 → 会话」中经 `SetPreferences`（`autoTitle`）修改。`Manager.Start` 以 `BRANDY_AGENT_AUTO_TITLE` 传给 bridge，所以修改只对之后启动的会话生效。浏览器预览在设置开启时，于新对话的第一次模拟回复后发出一个固定的 `session_info_changed`。

测试：`internal/bridge/bridge.test.ts`（适用判定、输入、取消、失败、`cleanTitle`、`callModelOnce`）、`internal/settings/settings_test.go`、`internal/app/service_test.go`、`internal/agent/manager_test.go`（环境变量）、`TestAutoTitleRealPi`（可选的真实 pi，配合假提供商）、`frontend/src/components/SettingsDialog.test.ts`。

## 压缩阈值

pi 在上下文超过 `contextWindow - reserveTokens` 时自行压缩，检查发生在运行的轮与轮之间和提示之前，不中止运行（`compaction.reserveTokens`，默认 16,384）。「设置 → 会话 → 上下文压缩时机」设置 pi 按每个模型上下文窗口的多大比例压缩：0 为默认，沿用 pi 的上限；否则为 50 到 95，界面提供 50 到 90、步长 10（ADR-046）。

选择框调用 `PiConfig.SetCompactAt`（`internal/piconf/compactat.go`）。它拒绝其他值，运行 `pi --list-models`，并在 pi 的设置锁下把 `compaction.modelOverrides["provider/model"].reserveTokens` 写进 pi 的 `settings.json`。窗口为 `w` 时阈值是 `w × 百分比 / 100`；只有窗口已知、阈值不低于 `2 × keepRecentTokens`、并且比 pi 自己的上限更早压缩时，模型才会得到覆盖值，所以窗口较小的模型沿用 pi 的上限（结果表见 ADR-046）。`pi --list-models` 的输出既没有表头、也不是 pi 的 "No models available." 提示时报错，不做任何修改。brandy 把写入的值记在 `settings.CompactOverrides` 中，只在覆盖值仍是这个值时才修改或删除它；用户自己写的 `reserveTokens` 会保留。关闭时删除 brandy 写入的值，并且不会创建原本不存在的 `settings.json`。阈值开启时，选择框下方显示「已应用到 N 个模型。」，N 是 `settings.compactOverrides` 的条目数，所以重新打开设置时仍然显示；上一次写入保留了用户自己的值的模型（`CompactAtResult.Kept`）最多列出三个，其余只给数量。旁边的「重新应用」把已保存的百分比再写一次，成功后弹出提示；保存了阈值却没有覆盖值时显示「已应用到 0 个模型。」。所有写入都经过 `writeCompactAt`（`frontend/src/lib/compact-at.ts`），它的 store 记录进行中的写入数和上一次写入保留的模型：写入进行期间选择框和「重新应用」不可用，在别处发起的写入会替换这里显示的保留模型。

在应用内做了会改变 pi 模型列表的操作之后，页面会重新写入已保存的阈值：`AppDialogs` 在提供商保存或删除之后（`onProvidersChanged`）以及登录终端以退出码 0 结束之后（`LoginDialog` 的 `onDone`）调用 `modelsChanged`（`frontend/src/app/models-changed.ts`）。它刷新已打开会话的模型列表，以 `CompactAtStored`（-1）调用 `SetCompactAt`，然后重新读取 bootstrap。收到 -1 时 Go 写入它保存的百分比，为 0 时什么都不写；`SetCompactAt` 在互斥锁下一次只执行一个调用，并在锁内读取已保存的百分比，所以还在列模型的写入不会把用户期间改掉的阈值写回去。`SaveProvider` 和 `RemoveProvider` 只写 `models.json`，所以提供商表单照常关闭、列表照常刷新；只要写入成功，`ProvidersSection` 就调用 `onProvidersChanged`，之后的重新读取失败时也一样。阈值没写成时另外弹出错误提示「压缩阈值未能按当前的模型更新：…」。Go 不会自行写阈值。

已知限制（ADR-046）：增删扩展路径或包、切换 pi 可执行文件都可能改变 pi 的模型列表，但不会触发写入，用「重新应用」。`models.json` 损坏时 pi 以退出码 0 结束、只列出内置模型，此时的写入会删除自定义提供商模型的覆盖值；修好文件后点「重新应用」恢复。pi 的文件写成功之后 brandy 自己的设置保存失败时，`SetCompactAt` 会报告（ADR-046 的已知限制）。

pi 在会话启动时读取设置，所以修改只对之后启动的会话生效。模型选择器中的「自动压缩」开关（`compaction.enabled`）会关闭压缩。

pi 以 reason "threshold" 报告这些压缩；输入框上方显示「上下文达到压缩阈值，pi 正在压缩」，期间发送的提示立即发出，由 pi 排队。

用户发起的压缩（「压缩上下文」、`/compact`）走 pi 的手动路径。任何手动路径的压缩期间 pi 都拒绝新的提示，所以 reducer 对 reason "manual" 设置 `compactionBlocksPrompt`（重新连接到正在运行外压缩的会话时也设置），`useChat.send` 暂缓消息（`held`）到压缩结束。暂缓期间 `Composer` 为只读，显示「压缩结束后发送 · Esc 取消」；按 Esc 或其取消按钮调用 `cancelHeld`，把消息留在输入框中不发送。`send` 检查之后压缩才开始、因而被 pi 以 "compaction is in progress" 拒绝的提示，同样暂缓，直到提示发出之后有一次压缩结束（`blocksEnded`，reducer 在 `compaction_end` 时计数）；若 pi 的应答到达前已有一次压缩结束（例如压缩瞬间失败），则立即重发。会话树导航期间 pi 也拒绝提示：`navigateTree` 在新分支显示之前设置 `navigating`，`send` 期间暂缓消息，导航结束计入 `blocksEnded`；此时提示文字为「会话树移动完成后发送 · Esc 取消」。暂缓期间输入框拒绝粘贴、拖入或选择的文件并给出提示，「附加文件」不可用。pi 自己的阈值或超限压缩在运行内进行，提示立即发送，由 pi 排队。

测试：`internal/piconf/compactat_test.go`（窗口解析、各窗口各比例的保留量、`keepRecentTokens` 覆盖值、保留用户的值、关闭、写出的 `settings.json`、模型列表为空和无法解析、brandy 没能记录的写入、不创建空的 `settings.json`、没有 brandy 设置的服务、按已保存值写入还在列模型时用户改了选择、删除旧下限留下的覆盖值）、`internal/settings/settings_test.go`（`CompactOverrides` 写盘、重新打开、清除）、`frontend/src/app/models-changed.test.ts`（提供商保存或删除之后以及登录之后按已保存值写入、期间控件不可用、单独的错误提示）、`frontend/src/components/PiConfigDialog.test.ts`（提供商已写入但重新读取失败时仍通知变更，写入失败时不通知）、`frontend/src/store/session-reducer.test.ts`、`frontend/src/store/chat.test.ts`（暂缓、取消、被拒绝的提示、压缩已结束后的拒绝、会话树导航、重新连接）、`frontend/src/components/Composer.test.ts`（暂缓时只读、暂缓时拒绝文件）、`frontend/src/components/SettingsDialog.test.ts`；`TestThresholdCompactionRealPi` 针对固定的 pi 版本检查：pi 在工具轮次与这次运行的下一次回复之间以 reason "threshold" 压缩，运行以 `aborted: false` 结束。

## 精简上下文

「精简上下文…」（「会话」菜单的 `slimContext`、命令面板、`SessionActions` 以及 `Composer` 中的上下文用量弹层）为当前对话打开 `SlimContextDialog`，它和关注点对话框一样记住打开时的会话。它读取 bridge 的 `brandy-agent:slim` 状态（`frontend/src/lib/context-slim.ts`），把 age 不小于所选保留轮数（1、2、3、5 或 10，默认 2）的轮次相加，显示将去掉的工具输出、图片和思考块数量以及 pi 的 token 估算。没有可改动的内容、状态缺失或 `canEditMessages` 为 false 时，「精简」不可用。`useChat.slimContext` 调用 `Agent.SlimContext`，后者发送 `/brandy-agent-slim <keep>`（1 到 100），然后像删除一样重新读取分支和统计。`ExtensionStatusRail` 不显示该状态。

bridge（ADR-040；`internal/bridge/bridge.ts` 中的 `slimContent`、`slimCandidates`、`pendingSlims` 和 `withSlimmed`）把被精简的条目记为自定义条目 `brandy-agent-slim`，在待生效期间于 `context`、`session_before_compact` 和 `session_before_tree` 中精简它们，并在下一个 `turn_end` 或 `agent_before_settle` 中为每个条目提交一条带精简内容的 `context_edit`，与删除在同一个处理函数里。记录在会话区折叠为一行「上下文已精简」（`lib/transcript.ts` 中的 `kind: "slimmed"`），显示数量和保留的轮数；提交之后，被精简的行带 pi 的「上下文中已修改」标记。浏览器预览发布固定的状态并记录精简。

测试：`internal/bridge/bridge.test.ts`（精简哪些内容、轮次 age 与状态、请求与边界提交、删除优先、压缩和会话树的准备数据、拒绝、对应条目不明确、待生效状态）、`internal/agent/manager_test.go`（命令和取值范围）、`frontend/src/lib/context-slim.test.ts`、`frontend/src/components/SlimContextDialog.test.ts`、`frontend/src/store/chat.test.ts`、`frontend/src/store/session-reducer.test.ts`、`frontend/src/lib/bridge-notices.test.ts`；`TestSlimContextRealPi` 针对固定的 pi 版本。

## 伙伴

`CompanionSection` 以展开列表或紧凑的头像视图显示用户和受信项目的伙伴文件；项目伙伴带「项目」标记。选择伙伴会在项目中新建对话，不会发送消息；手写的文件此时获得 UUID。侧边栏和对话顶栏都能打开伙伴编辑器，可编辑名称、简介、角色提示词、头像和要去掉的 pi 系统提示词段，并显示文件路径。这些段分成两组复选框：pi 自带提示词，以及用户和项目的内容；组复选框勾选或清除组内各段，只勾选部分时显示半选状态。无法加载的文件连同原因列在弹出层中。迁移失败时显示错误和「重试」，`companions.json` 损坏时显示「重置索引」。窗口重新获得焦点时重新读取列表。文件格式、索引、提示词注入和会话元数据见[伙伴架构](architecture.zh.md#伙伴)。

测试：`internal/companions/*_test.go`、`internal/agent/companions_test.go`、`internal/settings/companions_test.go`、`internal/trust/trust_test.go`、`internal/bridge/bridge.test.ts`、`frontend/src/components/CompanionSection.test.ts`、`frontend/src/components/CompanionDialog.test.ts`、`frontend/src/lib/companion-list.test.ts`、`frontend/src/lib/companion-hide.test.ts`；`TestCompanionHiddenSectionsRealPi` 检查真实 pi 发出的请求。

## 流式输出

pi 把 token 增量作为 `message_update` 事件发送。Go coalescer 按会话、类型和内容索引，在 16 ms 窗口内合并。

前端 store 保存 `live` 助手对象。`text` 和 `thinking` 事件更新实时块。`message_end` 追加完整条目，并清空实时对象。

会话状态及其事件转换放在 `store/session-reducer.ts`（`reduceEvent`、`reduceExit`），不引入 IPC、toast 或存储。`store/chat.ts` 的 `applyEvent` 把事件交给它，并补上副作用：刷新统计、处理扩展 UI 请求。pi 退出时，`reduceExit` 同时清掉队列和重试，因为进程已无法再执行它们。

边界：

- 非增量事件先 flush 待处理文本。
- 工具调用开始和结束会 flush 文本。
- 内容索引和类型相同的增量合并。
- `message_end` 的完整消息替换实时块。

测试：`internal/agent/coalesce_test.go`、`frontend/src/lib/transcript.test.ts`、`frontend/src/store/chat.test.ts`、`frontend/src/store/session-reducer.test.ts`。

## 会话记录

`frontend/src/lib/transcript.ts` 从以下来源生成显示项：

- JSONL 或实时 store 中的会话条目。
- 实时助手块。
- 工具运行记录。

工具调用和工具结果按 id 配对。孤立工具结果单独成行。压缩摘要和分支摘要显示为分隔行。扩展 `custom_message` 按顶层 `content` 渲染；旧的 `{role, content}` 对象也支持。`background-task-notification` 条目显示为紧凑提示，包含任务名、状态、错误和退出码，不再显示原始 XML。

pi 的 `context_edit` 条目改变模型看到的某条较早的用户、助手、工具结果或扩展消息，但不改动消息本身（ADR-035）。`sessions.Read` 把它们连同 `targetId` 和原始 `replacement` 一起传给页面；它们本身不占一行。已加载分支上对某个目标最新的编辑，把该行标记为「已移出上下文」（`replacement: null`）或「上下文中已修改」。被 pi 在自动重试或超限压缩前移出的失败回答，折叠成一行灰色的「失败的回答，已移出上下文」，展开后显示错误。没有内容的失败回答仍不占一行。运行期间收到的编辑，其目标在页面中仍是 live id；reducer 设置 `rereadAfterRun`，store 在 `agent_settled` 后重新读取最新一页。读取期间条目有变化时放弃这次结果，在下一次运行结束后再读。

用户消息或回复可以从模型上下文中删除（ADR-037）。页脚的「删除」打开确认框，说明消息仍保留在会话文件中、不释放磁盘空间；只有会话就绪且空闲时才提供「删除」，已被压缩进摘要的消息「删除」不可用，并用提示说明原因。store 像「从这里分叉」一样把 live id 解析成 pi 的条目（`persistedEntryId`，按角色和时间戳匹配），调用 `Agent.DeleteMessages`，再按 pi 的 leaf 读取最新一页。Go 发送 `/brandy-agent-delete delete <entryId>`；bridge 在 pi 运行时拒绝，记一条 `brandy-agent-delete` `{ ids }`，用户消息带上整轮，回复带上它的工具结果；在下一个 `turn_end` 返回 pi 自己的 `context_edit` 草稿之前，bridge 在 `context`、`session_before_compact` 和 `session_before_tree` 事件中执行删除。`lib/deleted-messages.ts` 汇总已加载分支上的记录和编辑。`applyMarks` 在增量折叠之后执行，所以删除或压缩不会重新折叠整个历史：它把每条删除记录的行折叠成一行「已删除 N 条消息」（`kind: "deleted"`），展开后显示这些行，不带操作，并标记已压缩的行；`createRowMarker` 只读取新追加的条目，直到其中出现删除记录、编辑或压缩。记录仍待生效（没有 pi 的编辑，之后也没有压缩）时提供「撤销」（`Agent.RestoreMessages`，`{ restore }`），只发送该记录的一个条目 id，由 bridge 恢复整条记录。回复只带走其后、下一条用户或助手消息之前的匹配工具结果，因为服务商会在不同轮次中复用调用 id；删除用户消息时，整轮中每条回复都按同样方式带走自己的结果，所以 `!` 命令之后的结果也随调用一起删除。

`SessionTranscript` 使用 TanStack Virtual。它渲染可见区域和 overscan，测量动态行，并在读者停留在底部时固定视口。

思考行把助手消息的 `durationMs` 显示为近似时长；pi 没有单独的思考计时。伴随工具调用的中间文本折叠到该段思考行中，最后的回答单独显示。每条消息的页脚显示本地时间；助手的模型、token、费用和耗时信息在悬停或焦点位于消息内时显示。提前停止的运行会显示停止原因。

Markdown 按需加载。`Markdown.tsx` 配置 Streamdown 的 code、math、CJK 和 Mermaid 插件。代码字号来自 CSS 变量。

在对话中查找基于数据而不是 DOM：虚拟列表只渲染一个窗口内的行。`lib/transcript-search.ts` 规定每行参与查找的文本（用户文本；助手回答的 Markdown 原文和错误信息，回答折叠进思考行时除外；分支摘要；扩展消息），不区分大小写匹配。思考、折叠的前置文本、工具调用和压缩摘要默认折叠，不参与查找。`TranscriptFind.tsx` 按行 id 记住当前结果，流式更新时保持不变。跳转经过 `bindTranscriptViewport().reveal()`，它先退出跟随模式再写入滚动位置：`virtualizer.scrollToIndex` 把未渲染的行带入视图，再把行内第一处结果滚动到可见位置：`revealInScrollers` 滚动行内包含它的每个滚动框（限高的代码块或表格、长行），`scrollToOffset` 滚动会话区。每次按键只计算一次结果；每行转为小写的文本按行对象缓存在 `WeakMap` 中：文本增量只重新处理正在输出的那一行；工具更新只重新处理包含该调用的那一行；新条目只处理它自己的行，以及它补全结果或授权的那次调用所在的行；打开会话、切换分支、加载更多、分叉或克隆会重新处理所有行。已渲染行（`[data-find-text]` 元素内）中的结果用覆盖文本节点的 DOM `Range` 定位，不包含代码块的语言标签，无论鼠标是否悬停。只匹配 Markdown 语法的结果仍计入行结果，跳转时显示该行顶部。定位后的结果用 CSS Custom Highlight API 绘制（`CSS.highlights`，`::highlight(transcript-find)` 和 `transcript-find-current`，颜色为 `--find-match` 和 `--find-current`），不修改已渲染的消息。没有该 API 的引擎（17.2 之前的 Safari 和 WKWebView、较旧的 WebKitGTK）只用当前行底色标出结果。行挂载或流式输出时，`MutationObserver` 每个动画帧最多重绘一次高亮：WebKit 18.2 不绘制在每个流式增量中同步替换的高亮。`⌘F` 与 WebView 没有冲突：mygo 的编辑菜单没有「查找」项，WKWebView 和 WebKitGTK 没有内置查找栏，WebView2 只在开启开发者工具时处理 `Ctrl+F` 等浏览器按键。

历史从末尾按页到达（ADR-031）。打开的会话保存最新的几页和 `earlier`，即它们之前一页的游标。首次滚动到最新消息稳定之后，到达顶部（第一行进入虚拟范围）或点击行上方的“加载更早的消息”会调用一次 `loadEarlier`；加载期间按钮显示“正在加载更早的消息…”，仍可获得焦点（`aria-disabled`）。只有会话的路径和游标仍然一致时，store 才应用这一页：插入到前面并采用这一页的游标。`session history changed` 会重新读取最新一页并提示；其他错误显示 toast 并保留游标。树导航之后重新读取时，如果新页最早的条目已经加载，已加载的页保留。行插入到前面时，视图顶部那一行保持原来的偏移（虚拟列表的 `anchorTo: "end"`），新行的实际高度与估计不同、回复正在流式输出、或这一页把原第一行折叠进某个调用时也一样；正在跟随最新输出时继续跟随（#322）；如果焦点原在“加载更早的消息”上，焦点移到第一条新行（P-092）。“计划”标签页先折叠 `todoSnapshot`，再折叠已加载的条目。在对话中查找和“代理”标签页只覆盖已加载的条目：`earlier` 存在时它们显示“更早的消息尚未加载。”和“加载更早内容”操作。

已结束的历史按增量折叠（`lib/transcript.ts` 的 `createTranscriptFolder`，由 `lib/use-transcript-items.ts` 使用）。它依赖 `ChatSession.entries` 的一条约定：条目只会在同一数组的副本末尾追加（保留之前的条目对象），或者被一次重新读取整体替换（条目都是新对象）。一个 O(1) 检查（第一个条目和上次的最后一个条目仍是同一对象，且数组变长）判断新条目是否为追加；此时只构建新行，toolResult 或授权条目、以及变化的工具运行，只重建显示该调用的行。其他情况都完整折叠：打开会话、分支导航、加载更多、分叉或克隆、数组变短、工具运行被移除、助手的调用与之前单独显示的结果配对，或者出现上下文编辑。未变化的行保留原对象，`TranscriptRow` 经过 `memo`，所以流式输出时这些行不会重新渲染。`memo` 会挡住切换语言时根组件的重新渲染，因此每行自己订阅语言，切换语言时行会重新渲染。

测试：`frontend/src/lib/transcript.test.ts`、`frontend/src/lib/transcript-folder.test.ts`、`frontend/src/lib/use-transcript-items.test.ts`、`frontend/src/lib/transcript-search.test.ts`、`frontend/src/lib/transcript-viewport.test.ts`、`frontend/src/components/SessionTranscript.test.ts`、`frontend/src/app/App.remount.test.ts`。

## 工具卡片

工具数据来自两个来源：

- `tool_execution_start`、`tool_execution_update` 和 `tool_execution_end` 事件生成 `runs` 记录。
- 会话记录中的工具结果消息带有最终结果。

`ToolCard` 显示工具名、目标、状态、耗时、输出、diff 或 patch、图片和参数。卡片默认折叠，不显示输出预览；展开后查看结果。长输出（超过 900 个字符或 12 行）限制为 12rem，并提供「展开全部」/「收起」控制；「展开全部」把上限提高到会话区可见高度的 70%（不低于 12rem），更长的输出在卡片内滚动。`ask_user_question` 调用显示为问题卡片，并标出已选答案；多个问题一次显示一个，可用上一个和下一个按钮翻页。

工具目标来自常见参数：`command`、`path`、`pattern`、`questions` 和 `description`。

测试：`frontend/src/lib/questions.test.ts`、`frontend/src/lib/transcript.test.ts`。

## 设置

`SettingsDialog.tsx` 保存当前分区、搜索、pi 路径草稿和对话框的保存状态。`components/settings/` 包含分区表和搜索匹配（`sections.ts`）、分区列表（`SettingsNav.tsx`），以及每个通用分区各自的组件。「外观」和「通知」是独立分区；独立的「提供商」页已删除，登录入口放在 pi 配置 →「模型和提供商」。pi 配置分区通过 `PiConfigPanel` 的 `section` 参数渲染，各分区组件在 `components/pi-config/`。首次访问后面板保持挂载，并保存所有分区的草稿，切换分区不会丢失编辑。设置对话框和该面板各自通过 `useSaveAction`（`lib/use-save-action.ts`）执行写入：一个忙碌状态禁用依赖它的控件，写入失败时显示错误提示。

搜索按当前语言匹配分区标签和设置关键词，并打开第一个匹配项。

`Select` 包装 Base UI Select；`Combobox` 包装 Base UI Combobox，支持过滤和可选的弹窗侧栏。
默认提供商和模型使用 `Combobox`。模型列表限定到一个提供商。提供商为「自动」时，
模型弹窗显示提供商侧栏，读者选择一个提供商来过滤列表。展开 Combobox 时会选中当前标签，输入即过滤列表，不会追加到原值。会话模型选择器有自己的搜索框。自定义提供商表单的 API 字段使用 `Autocomplete`：可以输入任意 API 名称，pi 的 API 名称作为建议列出。

「技能」把添加路径放在列表上方，输入时过滤技能，并链接 skills.sh。「扩展」把扩展路径和包的添加表单放在各自列表上方。「MCP 服务器」提供 pi 的 MCP 文档链接。

不使用原生 select 和 checkbox。`Checkbox` 包装 Base UI Checkbox；在忙碌的 fieldset 中显式禁用。

## 输入框

`Composer.tsx` 处理文本、草稿、附件、文件搜索、命令和模型选择入口。

- 草稿按会话保存在 `brandy-agent:draft:` 键下。等待确认期间不允许重复提交。pi 确认后才清除本次提交的草稿和附件，保留等待期间的修改。
- `@` 搜索调用 `Files.Search`。Go 服务缓存文件列表，并按 basename 和路径评分排序。
- `/` 列出 `get_commands` 返回的命令。
- 图片最大 10 MB，文本文件最大 512 KB，作为附件。
- 发送键来自 `settings.sendOnEnter`。
- 会话的 `prompt` 默认使用 `streamingBehavior: "steer"`。pi 根据实际状态开始运行或排队。
- `QueuedMessages.tsx` 在输入框上方显示 pi 的队列（`queue_update`）和自动重试（`auto_retry_start`/`auto_retry_end`）。「编辑排队消息」调用 `Agent.ClearQueue`（`clear_queue`），一次移除全部排队的 steering 与 follow-up 消息，只返回文字；store 把它放在当前草稿之前。pi 不能单独移除某一条。排队消息的图片以及扩展用 `deliverAs` 加入队列的自定义消息会被丢弃，因为 `clear_queue` 清空 pi 的整个 agent 队列，却只返回用户文字。
- 停止遵循 pi 文档中的 Esc 行为：会话流式输出期间总是先发 `clear_queue`（本地队列可能落后于 pi 刚排队的 prompt），恢复返回的文字，再发 `abort`；`clear_queue` 失败也照样发 `abort`。不先清队列时，`abort` 之后 pi 会继续运行剩余的排队消息。
- 「停止重试」调用 `Agent.AbortRetry`（`abort_retry`）。pi 只能取消下一次尝试之前的等待，所以按钮只在倒计时期间显示，等待结束后 store 也不再发送。store 给会话打上标记（`retryCancelling`；等待期间和尝试进行中点停止都会打上，因为 pi 的 abort 在这两种情况下都以「Retry cancelled」结束重试）；pi 结束重试时只有错误为「Retry cancelled」才隐藏，下一次 `auto_retry_start` 会清除标记，之后真实的失败仍会显示。重试期间，模型错误显示在重试行里，不再显示横幅；与重试无关的先前错误仍留在横幅中。倒计时以收到 `auto_retry_start` 的时刻加 `delayMs` 为终点。
- 删除会话文件时一并删除它保存的草稿（`discardDraft`），之后同一路径出现的新文件从空草稿开始。
- `QueuedMessages.tsx` 还显示正在进行的压缩及 pi 的 `compaction_start.reason`：manual（手动）、threshold（上下文达到 pi 的上限或 brandy 的[压缩阈值](#压缩阈值)）或 overflow（请求超出上下文窗口，pi 压缩后重试一次）。未知原因原样显示。`SessionAnnouncer` 播报压缩开始及其原因；压缩行本身不是实时区域。
- 错误横幅记录错误来源（`errorSource`，ADR-035）：失败的回答（`stopReason` 为 "error" 的 `message_end`，或重试次数用完）、pi 未能恢复的超限（reason 为 "overflow" 且带 `errorMessage` 的 `compaction_end`），或失败、被中止的压缩。对这些错误，横幅提供「压缩上下文」和「关闭提示」；pi 表示没有可压缩内容或已经压缩过时，不提供「压缩上下文」。其他错误仍提供「关闭」，即关闭会话；pi 退出后的任何错误也是如此，因为 `reduceExit` 会丢弃 `errorSource`，且只有会话就绪时横幅才拿到来源。横幅在持有焦点时离开，会把焦点还给输入框（`useFocusLeave`）；「压缩上下文」在按钮禁用之前就把焦点移到输入框。`lib/compaction-notices.ts` 把 pi 的压缩消息映射为说明下一步做法的文案，未知消息原样显示。reason 为 "overflow" 的 `compaction_start` 会清除失败回答的错误，因为 pi 正在恢复；成功的 `compaction_end` 清除任何带来源的错误。页面不匹配 pi 的超限规则，只从这些 reason 得知错误是否属于超限。
- 「压缩上下文」（菜单、快捷键、上下文面板或横幅）调用 `useChat.compact`。成功时清除带来源的错误，把上下文用量标为未知，并重新读取统计，因为 pi 在手动压缩后不发 `agent_settled`；任何成功的 `compaction_end` 也会刷新统计。pi 拒绝压缩（`pi compact: …`）时不弹 toast，因为它的 `compaction_end` 已把原因放进横幅。超过 `Manager.Compact` 期限（180 秒；toast 不写时长，以免与之不一致）的压缩弹出警告 toast：pi 可能仍会完成并发送 `compaction_end`。
- 「带关注点压缩…」（「会话」菜单、命令面板、会话操作菜单和上下文面板）打开 `CompactFocusDialog`，走同一路径，并把用户的文字作为 `compact` 命令的 `customInstructions` 发送；pi 1.6 及以上把它以 "Additional focus" 追加到摘要提示词。普通的「压缩上下文」在各处仍是一步操作，对话框是额外的入口，而不是它前面多出的一步。对话框属于打开它时的活动对话（`SessionCompactFocusDialog`）：对话框打开期间原生菜单仍可使用，切换对话不会改变它的目标；它显示该对话的压缩状态，该对话停止运行时自动关闭。压缩开始时对话框关闭，进度由压缩行、播报区和 toast 报告。`Manager.Compact` 用一个可选参数接收关注点，而不是再绑定一个方法：去掉首尾空白，替换无效 UTF-8，空白关注点不发送，超过 `MaxCompactFocus`（4,000）个 rune 时截断，因此不会把中文字符切成两半。页面按码点计算同一上限（`lib/compact-focus.ts`），超出时禁用「压缩」，因此截断只是 IPC 边界的保护。pi 自带的摘要提示词已经是结构化的交接检查点（目标、约束、进展、决定、下一步、关键上下文），所以 brandy 不另加交接预设；摘要已保存在会话的 `compaction` 条目中，brandy 也不把它另存为文件。
- 压缩后，直到下一次回答前，pi 报告的 `contextUsage.tokens` 和 `percent` 为 null。reducer 在成功的 `compaction_end` 时丢弃旧用量，上下文按钮显示「?」和「上下文已压缩，下一次回答后才能得知用量」，而不是 0% 或旧百分比。
- 点击上下文百分比打开面板，显示精确的已用/总 token 数，以及按系统提示词、工具、技能、项目上下文和消息估算的拆分、可用空间和「压缩上下文」操作。`sessions.Read` 从系统消息补丁和最近的压缩快照重建当前系统提示词；分类值使用 pi 的字符估算，并标注为估算。伙伴对话中，页面用 `sessions.Read` 返回的分段估算减去该伙伴屏蔽的段（`lib/companion-hide.ts`）。

测试：`frontend/src/store/chat.test.ts`、`frontend/src/store/session-reducer.test.ts`、`frontend/src/components/QueuedMessages.test.ts`、`frontend/src/components/CompactFocusDialog.test.ts`、`frontend/src/lib/compact-focus.test.ts`、`frontend/src/components/SessionErrorBanner.test.ts`、`frontend/src/lib/compaction-notices.test.ts`、`internal/agent/manager_test.go`、`internal/files/files_test.go`、`internal/sessions/sessions_test.go`；`TestContextOverflowRealPi` 检查 pi 的超限恢复事件及其写入的 `context_edit`；`TestAutoTitleRealPi` 检查关注点进入 pi 的摘要请求。删除消息：`frontend/src/lib/transcript.test.ts`、`frontend/src/components/DeletedMessages.test.ts`、`internal/bridge/bridge.test.ts`、`internal/sessions/sessions_test.go`；`TestDeleteMessagesRealPi` 针对 pi 检查请求、压缩、编辑、撤销和分支范围。

## 项目信任

`internal/trust/Inspect` 生成资源列表。

- 检查工作区根目录的 `.pi` 资源。
- 检查工作区和所有上级目录的 `.agents/skills`。
- 排除用户自己的 `~/.agents/skills`。
- 先读 brandy 保存的决定，再读 `~/.brandy-agent/agent/trust.json` 中最近的上级记录。不读取终端 pi 的信任文件。
- 未决定的项目显示信任对话框。
- 信任时保存资源指纹。资源有任何变化（新增、删除或编辑文件）时，项目回到未决定状态，对话框以「项目资源已变化」打开并列出当前资源。显式拒绝保持不变。
- 没有指纹的旧信任决定或 pi `trust.json` 批准，在首次使用时以当前指纹沿用，不弹窗。

`Agent.Start` 读取同一状态，信任的项目用 `--approve` 启动；页面不再发送信任标志。保存决定失败时不启动会话。brandy 从不写入 pi 的信任文件。

测试：`internal/trust/trust_test.go`、`internal/trust/snapshot_test.go`、`internal/agent/surface_test.go`、`internal/settings/settings_test.go`。

## 审批与计划模式

`internal/bridge/bridge.ts` 在 pi 进程内运行。

- `tool_call` 处理程序检查开关、会话的权限模式和工具输入。顺序：先执行计划模式的拦截；开关关闭或模式为完全权限（`allow`）时直接放行；然后检查会话授权；再执行 Smart 检查（`classify`）；然后检查已保存的授权（ADR-043）；自动授权下最后检查底线并做 AI 判断（ADR-026，见[架构](architecture.zh.md#审批和计划模式)）。
- 开关（`BRANDY_AGENT_GUARD=on|off`）在进程启动时由「使用 brandy 审批」和防护检测决定（`app.GuardGate`），因此修改设置只对之后启动的会话生效，不影响运行中的会话。模式（`smart` 即默认权限，`auto` 即自动授权，`allow` 即完全权限）属于会话：`session_start` 时桥接从 `getEntries()` 恢复最后一条 `brandy-agent-permissions` 自定义条目，因此会话树导航不改变模式；没有条目时使用 `BRANDY_AGENT_PERMISSION_MODE`，即启动时设置中的默认值（新对话可由 `StartRequest.PermissionMode` 指定）。没有条目时，桥接在第一次 `before_agent_start` 时追加一条，因此打开会话不会写入会话文件。`/brandy-agent-permissions <mode>` 命令立即切换（运行中也一样），追加一条条目，并重新发布 `brandy-agent:guard`；无效值或开关关闭时不做任何改变。分叉和克隆在同一个 pi 进程中进行：桥接把最近的会话文件和模式记在一个 `Symbol.for` 全局变量上，`session_start` 的 `reason` 为 `"fork"` 且 `previousSessionFile` 匹配时，把该模式追加到新会话。状态 `brandy-agent:guard` 的值是模式，开关关闭时不设置；输入框的权限按钮读取它，状态栏不显示它。
- Smart 检查破坏性 shell、敏感文件、shell 命令和编辑/写入中的工作区外路径，以及修改类工具。shell 路径片段包括盘符、UNC 和反斜杠相对路径；在 Windows 上按 Windows 路径规则比较。
- shell 命令检查两遍（ADR-010）：正则规则读原始文本；按解析结果判断的命令规则（`commandRisks`）从解析器给出的单词中读程序名、子命令和选项。因此引号、转义、`$'…'`、续行、PowerShell 的反引号和 `&`、包装命令（`command`、`env`、`xargs` 等）、`npx`/`bunx`/`pnpm exec`、`corepack <工具>`、`Start-Process`、复合命令、子 shell 和命令替换都藏不住 `rm -rf`、`chmod -R`、`dd if=`、系统命令和包命令（#334）。包命令分两类：npm、pnpm、yarn、bun 对项目的变更（install、add、remove、uninstall 及其别名，publish）是 `destructive:package_change`；改动整台机器或用户配置的是 `destructive:package_install`，包括全局选项、`yarn global …`、`link`、`npm|pnpm|yarn config set`、`pnpm env use`、`pnpm setup`、`bun upgrade`、`corepack enable`，设置 `npm_config_global`、`npm_config_location` 或 `npm_config_prefix`，以及 `pip`、`pipx`、`uv tool`、`brew`、`cargo`、`gem`、`go install`、`deno install -g`、`volta`、`nvm` 的安装。解析器读不出的程序名（`$PM i -g x`、通配符）按四个包管理器中的任意一个读取，后面带 `-r` 和 `-f` 时还按 `rm` 读取；读不出的子命令（`npm $verb x`）算作变更。
- 命令规则的限制（它是护栏，不是沙箱）：不读取别名、shell 函数、花括号展开（`{npm,i,-g,x}`）、存放选项的变量（`npm i $flags x`）、由脚本或 `package.json` 脚本运行的命令，也不读取已经让安装变成全局的配置（含 `global=true` 的 `.npmrc`、已导出的 `npm_config_global`）；写 `.npmrc` 本身会作为敏感文件询问。安装器清单并不完整：不需要 `sudo` 的系统包管理器（`winget`、`scoop`、`choco`、以 root 运行的 `apt`）、`volta` 和 `nvm` 以外的版本管理器，以及本地的 `deno add`、`uv add` 不询问。不在包装命令表中的程序后面，加引号的命令不按命令读取（`ssh host 'npm' i -g x`、`uv run 'pip' install x`、`docker exec c 'rm' -rf /x`）。不属于已知文字命令的程序，其带引号参数中形似命令的文字（`gh pr create --body 'npm link'`）会询问，与此前 `npm install` 的情况相同。`--` 之后的全局选项是传给脚本的，但 `npm test -- -g update` 仍会询问。
- 审批对话框的 select 标题为 `brandy-agent:approval` 加一行 JSON，含风险代码、底线代码和 AI 判断说明；由 `frontend/src/lib/approval.ts` 解析和翻译。AI 放行的调用会有一条 `brandy-agent-approval` 条目，在工具卡片上显示为「已自动授权」标记。
- 对 `read`、`grep`、`find`、`ls`，Smart 只用 `path` 参数检查敏感文件和 `~/.ssh`、`~/.aws`、`~/.gnupg`，以及 `PI_CODING_AGENT_DIR` 中的 `auth.json`、`models.json`、`mcp.json` 这三个确切路径；并检查最后一段指向敏感文件名的 `grep` `glob`：字面量段按路径判断，模式需匹配某个敏感样例名且不匹配 `a.ts`、`a.json`、`README.md`。`grep` 的搜索根是 agent 目录或其上级时询问，除非 glob 不可能匹配这三个 agent 文件。`grep` 的搜索根是 `~/.ssh`、`~/.aws` 或 `~/.gnupg` 的上级时询问，除非 glob 的目录部分排除了该目录。macOS 和 Windows 上路径比较不区分大小写。工作区外的读取不询问，因为 pi 从那里加载技能和文档。
- 路径按 pi 工具的规则规范化：去掉开头的 `@`，把 `file://` URL 转成路径。
- `internal/guard` 只在 `settings.json` 的 `packages` 列出已知 guard 时报告（npm 按不带版本的包名；Git URL 和本地路径按最后一段；排除 `extensions: []`）。测试：`internal/guard/guard_test.go`。
- 会话 grant key 是 `工具 + 命令或路径`，再加上 `grep` 的 glob。
- 始终允许（ADR-043）：设置了 `BRANDY_AGENT_GRANTS_FILE` 和 `BRANDY_AGENT_GRANTS_WORKSPACE`（Go 只为被明确信任的项目设置，即 `trust.Info.GitAllowed`）且 `savable()` 成立时，bridge 才提供该选项。Go 在 `internal/agent/always.go` 中记住每个提供了该选项的请求，在 `RespondUI` 转发回答之前保存授权。「设置 → 审批」按项目列出授权（`components/settings/ApprovalGrants.tsx`；`Desktop.ApprovalGrants`、`RevokeApprovalGrant`、`ClearApprovalGrants`）。测试：`internal/approvals/approvals_test.go`、`internal/agent/always_test.go`、`internal/bridge/bridge.test.ts` 中的 `saved grants` 部分、`frontend/src/components/settings/ApprovalGrants.test.ts`，以及 `TestAlwaysAllowRealPi`。
- 拒绝调用时返回 `{ block: true, reason }`。
- 计划模式限制活动工具，注入指令，并阻止修改类工具和常见修改 shell 命令。
- 计划状态保存在 `brandy-agent-plan` 条目中，并在会话启动时恢复，恢复时不追加条目。
- 批准计划：bridge 把计划回复的条目 id 发布为 `brandy-agent:plan-candidate`；会话空闲时由 `PlanApprovalDock` 提供批准（`lib/plan-approval.ts`）。「批准并开始」发送 `/brandy-agent-plan approve <entryId>`；bridge 复核 id、关闭计划模式，并发送 `brandy-agent-plan-execute` 自定义消息开始执行。会话记录中这条消息显示为「计划已批准，开始执行。」标记，不显示其模型输入。见 ADR-009。
- 计划审阅：`PlanReviewDialog.tsx`（`PlanReviewDialogs` 为每份草稿挂载一个 `SessionPlanReviewDialog`，以对话和计划条目为键；`app/use-app-dialogs.ts` 用 `openPlanReview`、`setPlanReviewOpen` 和 `dropPlanReview` 维护草稿列表，因此每个对话在其计划仍被提供时保留自己的草稿）以 `planText` 为起点（最后一条消息条目是所提供的回复时取它，也包括页面重新读取文件前添加的那条回复）。`planReview` 只保留修改过的计划和非空备注；`approveCommand` 把它们以 JSON 追加到命令后，所以未修改的审阅发送的是普通命令。`approvePlan` 先通过 `chooseModel`（模型选择器的路径）切换到不同的模型，pi 拒绝或报告了另一个模型时抛出错误且不批准（`chooseModel(…, strict)`：不保存默认模型，也不弹模型选择器的提示）。`parsePlanReview` 拒绝 `plan` 和 `notes` 以外的任何键。bridge 的 `parsePlanReview` 读取 JSON，`executePrompt` 把修改后的计划和备注加入模型输入，execute 消息的 `details`（Go 传为 `data`）把它们带到会话记录的 `plan-approved` 行（`PlanApproved.tsx`）。

测试：`internal/bridge/bridge.test.ts`。

## 更改、文件与 Git

`internal/gitx` 用固定超时读取 Git 状态，且只在受信项目中读取（ADR-021；接线和加固见[架构](architecture.zh.md#git)）。

- 每条命令都设置 `GIT_LITERAL_PATHSPECS=1`，`a*`、`[id].tsx` 这类路径只指向同名文件。
- `Status`、`Diff`、`Revert` 先解析一次仓库顶层目录，再在顶层运行 Git。状态行路径相对仓库根，`Diff` 和 `Revert` 接收同样的路径；项目是仓库子目录时也一样。`Status.root` 是该顶层目录，diff 对话框的「显示」用它拼接行路径；文件预览的「显示」则用项目路径拼接列表中的路径。两者都调用 `frontend/src/lib/reveal.ts` 中的 `revealFile`，失败时以 toast 提示；`Desktop.Reveal` 只在文件管理器中显示该项。
- `Status` 解析 `status --porcelain=v1 -z` 和 `diff --numstat -z`。任一列为重命名或复制时，下一条记录是原路径。
- 重命名使用新路径匹配统计。
- `Diff` 返回 `HEAD` 差异；未跟踪文件返回完整新增。
- 未跟踪文件的行数统计和 diff 只读取解析后位于仓库内、为常规文件且不超过 2 MiB 的文件；打开时不阻塞、不跟随末级符号链接，打开的文件必须就是检查过的那个，读取本身也有上限。否则行数为 0，`Diff` 返回错误提示而不是 diff。
- `Revert` 先运行 `status -z -- <path>`，只有恰好返回一条记录、路径与请求逐字节相同且不是目录时才继续。未跟踪、新增、重命名、复制的记录在该路径上没有 `HEAD` 版本，一律拒绝；更改面板也不为它们显示还原按钮。之后使用 `git restore --source=HEAD --staged --worktree`。
- `Status` 为每一行给出 `staged`（暂存区一列）和 `unstaged`（工作区一列）；部分暂存的文件两者都有。行首复选框据此显示为勾选、半选或未选；点击时，完全暂存的行运行 `UnstageFile`，其他行运行 `StageFile`；有冲突（`U`）时禁用。
- 暂存和提交遵循 ADR-042。`Hunks`、`StageHunks`、`UnstageHunks`、`DiscardHunks`、`StageFile` 和 `UnstageFile` 读取完整的 `status -z`，只有恰好一条记录的路径与请求相同时才继续，因此已暂存的重命名会带上原路径。`Hunks` 返回一个路径的两侧，每个代码块带 id、头部、行和计数；或者返回 `whole` 及原因（`untracked`、`conflict`、`binary`、`new`、`deleted`、`renamed`、`submodule`、`symlink`、`large`、`other`），文本内容还附上该侧的补丁；`modeChange` 标出按代码块暂存时不包含的权限变化。代码块写入最多接受 10,000 个由 64 位小写十六进制组成的 id，按当前 diff 重新拼出补丁，缺少任何 id 时返回 `ErrStale`。`Commit` 接收提交信息，返回短哈希和标题。
- diff 对话框列出 `Hunks` 的「未暂存」和「已暂存」两部分，每部分有一个全选复选框，每个代码块有一个以所属一侧和行范围命名的复选框（「未暂存代码块，第 12–19 行」）。「暂存所选」「丢弃所选」（先经危险确认）和「取消暂存所选」作用于所选 id；只能整体处理的一侧提供「暂存文件」或「取消暂存文件」并说明原因。每次操作之后，无论成功与否，对话框都会重新读取代码块、清空选择、刷新面板，并在获得焦点的控件消失时把焦点移到对话框正文。「复制补丁」仍复制 `Diff` 给出的相对 `HEAD` 的 diff。
- 更改列表下方的提交框（仅在 Git 可以运行时出现）有提交信息输入框和「提交」按钮；在提交信息非空白且有已暂存文件之前禁用；在输入框中按 `Mod+Enter` 提交。成功的提示显示哈希和标题并清空输入框；被拒绝时保留内容。说明文字注明不运行钩子，也不签名提交。
- 提交框上方的「审查…」请 pi 对未提交的更改、已暂存的更改或分支自某个基准以来的提交进行只读审查（`ReviewDialog.tsx`、`Agent.StartReview`）。Go 用 `gitx.Review` 读取差异（经信任检查，基准先检查再核实，200 KiB 截断），桥接层运行一次只读运行，必须以经过核对的结论结束；对话记录显示「已请求审查」行和结果（`ReviewRows.tsx`、`lib/review.ts`）。见[架构](architecture.zh.md#审批和计划模式)和 ADR-044。
- 工作树列表、创建和移除封装 `git worktree`。`AddWorktree` 返回 `trustSaved`：新工作树已继承源项目的信任，或已创建但打开时需要确认信任。
- 在不受信仓库中，`Status` 返回 `needsTrust: true` 和仓库根目录，不运行任何命令；其他方法返回 `ErrUntrusted`。

`internal/files` 在受信仓库中列出 Git 文件，否则遍历工作区（遍历不读取 `.gitignore`），按工作区和来源缓存列表 20 秒，并按大小限制预览。预览解析符号链接，并检查工作区边界。

`RightPanel` 只保存当前标签，并以项目路径为 key 渲染 `ProjectPanel`。因此切换项目时，上一个项目的状态、文件列表、搜索、已打开的 diff 或预览以及待确认的还原都会丢弃，不会作用到下一个项目。`ProjectPanel` 在挂载时、每次信任对话框关闭后（来自 `App` 的 `trustRevision`）以及刷新时读取 `Desktop.WorkspaceTrust`。状态、文件列表和搜索都等待这次读取。只有 `canRunGit`（`gitAllowed` 且有 `gitRoot`）时才读取 Git 状态；文件列表和搜索总会运行，Git 不允许时由后端遍历文件夹。没有 `gitRoot` 时，更改标签显示“不是 Git 仓库”且不带按钮；Git 不允许或 `Status` 报告 `needsTrust` 时显示信任状态和「检查信任」（`gitCommonDir` 存在时还显示共享 Git 目录）；信任状态读取失败时显示错误。

「文件」标签向 `Files.List` 请求 301 项，显示前 300 项，超出时给出提示。非空查询去掉首尾空白后停顿 100 ms 发给 `Files.Search`，上限 50，因此覆盖整个缓存列表，排序与输入框 `@` 相同（`Search` 会把大于 50 的上限改成 12）。只有属于当前查询的结果才会显示；列表刷新的时机同样会重新搜索。两者都读取缓存列表，该列表最多 50,000 个文件。

测试：`internal/gitx/integration_test.go`、`internal/gitx/read_unix_test.go`、`internal/gitx/gate_test.go`、`internal/gitx/hardening_test.go`、`internal/gitx/entry_test.go`、`internal/files/files_test.go`、`internal/files/trust_test.go`、`internal/workspace/gitrepo_test.go`、`internal/trust/git_test.go`、`frontend/src/components/RightPanel.test.ts`、`frontend/src/components/WorktreeDialog.test.ts`、`frontend/src/components/TrustDialog.test.ts`。

## pi 配置

`internal/piconf` 读取 brandy 档案中的 pi 个人配置。「设置 → pi 配置 → 默认值」列出实际的 agent 目录和配置文件路径。模型发现和应用内登录使用同一档案。

- `Inspect` 读取 `settings.json` 的默认值和资源、`models.json` 的提供商（包括 JSONC 注释和尾随逗号）、发现的技能文件夹、pi 会加载的扩展文件夹、包来源，以及 `List` 按工作区信任状态返回的 MCP 服务器。没有项目时也读取用户级 MCP 服务器；项目级服务器带有信任状态。
- 信任前只列出项目配置的路径，不读取内容。信任后列出发现的项目级资源，并显示 `internal/trust` 的活动状态；项目默认值单独显示，用户默认值仍可编辑。
- 用户级配置的指纹控制确认提示。其中 MCP 部分只来自个人 `mcp.json`（`userMcp`）：增加、修改或切换项目覆盖不改变指纹，修改被项目覆盖的个人服务器会改变指纹。启动时的「空配置」判断使用同一份个人列表。
- 项目 `.pi/settings.json` 打开前必须不存在或是普通文件；FIFO 或设备文件作为警告报告，不会阻塞。
- `Models` 运行 `pi --list-models`，解析提供商和模型列，供默认模型选择器使用。
- `SetDefaultModel` 只写入个人默认提供商和模型。`chooseModel` 在 `set_model` 确认所请求的组合后调用它，保存失败时单独报告错误，并保留会话返回的模型。启动、恢复会话和思考级别变更不调用它。
- `chooseThinking` 为 `openai-completions` 推理模型设置**关闭**前先调用 `PrepareThinkingOff`。对 `models.json` 中没有 `thinkingLevelMap.off`、也没有 `compat.thinkingFormat`、端点又不是 pi 能识别的主机的模型，它发送几次流式探测请求，写入能关闭思考的请求字段（`compat.thinkingFormat`，`openai` 另写 `off: "none"`）；模型始终思考时写入 `off: null`。写入后 store 重新加载所有已打开会话的模型，再设置**关闭**或给出提示；检测失败时不写入并保持原级别（ADR-032）。
- `SetDefaultModel`、`SetDefaults`、`SaveProvider`、`RemoveProvider`、`AddPath`、`RemovePath`、`AddPackage` 和 `RemovePackage` 原子写入 pi 的 `settings.json` 或 `models.json`。每次修改持有该文件的锁（pi 也使用的 `settings.json.lock`，或 `models.json.lock`），两次保存不会丢失其中一次的修改；未知字段、旧版 `skills` 对象字段和模型字段会保留。顶层对象后还有多余数据的文件不会被重写。
- `settings.json` 重写为纯 JSON：brandy 不编辑的数字保持原文；键顺序和格式会被重写。
- `models.json` 在原文件上修改（ADR-027）。持锁期间，brandy 只读取一次字节，用自己的 pi 兼容读取器（`jsonx.StripJSONC` + `parseObject`：接受 `//` 注释和尾随逗号，不接受块注释）解码。`jsonx.Patch` 比较解码结果和修改后的值（模型按 `id` 匹配），`jsonx.ApplyPatch` 通过 `github.com/tailscale/hujson` 把这些操作应用到文件上，只重写插入、移动或删除的值周围的空白。改动的值之外，注释、尾随逗号、键顺序和数字原文都保持不变。结果必须用同一个读取器解码回修改后的值，否则不写入；没有改动就不写入。读取器拒绝的文件不会被写入（`parse models.json: …`），hujson 无法应用的修改返回 `edit models.json: …; edit it by hand`。缺失、为空或只含空白的 `models.json` 按 `{}` 读取。
- `Inspect` 按文件顺序列出提供商的模型，每个模型带可编辑字段（`id`、`name`、`contextWindow`、`maxTokens`、`reasoning`、`input`，以及 `thinkingLevelMap` 中值为字符串或 `null` 的七个级别）、`prevId`（载入时的 id），以及仅供显示的原始 JSON `samplingParams`/`samplingParamsByThinkingLevel`；每个提供商带 `entryHash`，即其条目（不含 API 密钥）的哈希。`input` 只包含 `text` 和 `image`；其他值按未设置显示，用户修改前保持原样。修改后的 `input` 只能包含这两个值，且不能重复。`entryHash` 与文件不再一致时，`SaveProvider` 拒绝修改（`models.json changed since this provider was loaded; reload it and try again`，页面用自己的文案显示）；它只写入与显示值不同的字段：未修改就保存不写任何内容，无法显示的值（`"reasoning": false`、`128000.5`、`1.5e5`、`"16k"`、数字形式的级别、空的或非字符串的提供商名称）保持原样。`thinkingLevelMap` 只写入有变化的级别；其他键保留，变空的映射会被删除。模型按 `prevId` 对应到文件条目；没有 `prevId` 的行只有在没有其他行认领时才使用与其 id 相同的条目，因此重命名的模型保留所有其他字段，用旧 id 新建的模型从空白开始。修改过的级别必须是七个级别之一，修改过的值去掉首尾空白后不能为空、不超过 100 字节且不含控制字符；文件中已有的值不再校验（ADR-027）。
- 用户 `settings.json` 中的路径若正好指向一行已列出的资源（`SKILL.md` 指向其技能文件夹），会以 `userRef` 挂到该行上，移除按钮据此删除声明，资源仍会列出。精确声明会接管该行从已声明文件夹继承的 `userRef`。没有自己行的声明文件夹会得到一行文件夹行；若 pi 已列出其中的资源，该行与它们一样为已加载。`stillDiscovered` 表示移除该 `userRef` 后资源仍会加载，确认框也会这样说明。项目声明不设置 `userRef`。
- `Inspect` 只返回 `apiKeySet` 和 `apiKeyEnv`；已保存的密钥不会发送到页面。保存的密钥写入 `models.json`，下次编辑时输入框为空。
- 只写入包声明，不安装包。pi 在会话启动时安装。
- `ListModels` 为提供商表单的「获取模型列表」列出提供商草稿的模型（[提供商模型列表](architecture.zh.md#提供商模型列表)，ADR-028）。它从不写入：勾选的 ID 只修改草稿，仍由 `SaveProvider` 照常保存。默认模型不受影响。`ProviderModelFetch.tsx` 以草稿的 API、基础 URL、密钥、移除密钥标记，以及已有提供商的 ID 作为列表的归属；任何一项变化都会通过 mygo 信号中止调用并丢弃列表。选择器是 `MultiCombobox`，与 `Combobox` 共用列表行和过滤，最多显示 200 个匹配项。勾选或批量添加的模型会带上提供商声明的参数（`lib/fetched-params.ts` 的 `listedToRow`）；草稿中已有的行从不改动。声明的输入模态依次来自 `modalities.input`、`architecture.input_modalities`，只保留 `text` 和 `image`；只有两者都不是列表时 `supports_vision: true` 才生效。只有声明了 `image` 才写入 `input`，纯文本声明沿用 pi 的默认值。输入框在当前模型的 `input` 不含 `image` 且已附加图片时给出提示。「全部添加（N 个）」按列表顺序添加草稿中还没有的模型，最多到 `MAX_PROVIDER_MODELS`；N 是实际会添加的数量，列表被截断时说明跳过了多少。`ProviderForm` 为每个添加的行保存一条提示（无效的声明值、提供商未声明的 token 字段），归属与列表相同的请求键，丢弃列表的变化也会丢弃提示；编辑某个字段会去掉提示中关于它的内容。提示从不发给 Go，也不保存。
- `Speak` 和 `SpeechVoices` 服务于「设置 → 语音」（[语音合成](architecture.zh.md#语音合成)，ADR-034）。`VoiceSettings` 保存一份 `settings.speech` 的草稿，并通过 `SetPreferences` 整体保存；试听用固定的一句话朗读草稿，无论是否已保存。服务下拉列出 `models.json` 中带基础 URL 且 API 类型为 OpenAI（或未指定）的提供商，保留已保存但已不存在的提供商，最后一项是「其他地址」，选中后显示基础 URL 和密钥变量字段。「读取音色」会在手动输入的音色 ID 旁填充一个下拉；每个音色显示为名称加括号里的 ID，没有名称时只显示 ID，选中后填入 ID。试听按钮依次为「试听」、等待音频时带转圈的「停止试听」、音频排入播放后的停止方块；修改字段、离开该分区或关闭对话框都会停止试听。试听失败时在分区的状态行显示原因，不弹提示，也不重试。「朗读回复」复选框对应 `speech.enabled`，随草稿的其余部分一起保存。
- 朗读（[语音合成](architecture.zh.md#语音合成)）：`speech.enabled` 为真且服务配置完整时，`AssistantMessage` 在「复制」旁显示「朗读」按钮，条件与「复制」相同（已完成、文字未折叠进思考的回复），并且 `speechText` 之后还有可读内容。按钮依次为「朗读」、首段音频排入前带转圈的「停止朗读」、之后的停止方块。它和「复制」一样在悬停或聚焦时才显示，正在朗读的那条回复上则始终显示。同一时刻只朗读一条：朗读另一条会停止前一条，点击正在朗读的那条即停止。显示另一个会话或关闭朗读会停止并取消请求。失败时弹出提示「朗读失败」并附原因。服务提供语音会话时，一条回复的各段作为同一个会话的各轮朗读，声音在段与段之间保持语调；没有对应的设置项。
- 自动朗读：朗读可用时，输入区有「自动朗读」开关（`readAloud.setAuto`），每次启动时为关，不保存。开关打开期间从输入区发出消息后，助手为它写下的内容会在当前显示的对话中边写边读：`App` 在发送消息时调用 `readAloud.prime()` 和 `arm(key)`，`ActiveTranscript` 在对话记录每次变化时调用 `follow(key, runMessages(items), running, stopped)`。它跟随已到达的文本，而不是转录区平滑显示出的文本（ADR-036）。`runMessages`（`lib/transcript-search.ts`）列出最后一条用户消息之后的助手消息及其全部文字，因此工具步骤之前的过渡话也会朗读。仍在输出的消息只取已经完整的句子，其余部分在消息结束时取走。一次朗读覆盖整次运行。打开开关不会朗读已有的内容；加载会话、重连和重新渲染都不会朗读，因为只取消息发出之后写下的文字。运行被停止或失败、点击正在朗读的回复或停止朗读、关闭开关、显示另一个对话时，朗读结束。下一条消息的回复会接替仍在朗读的上一条。运行只要被看到过（处于运行中，或出现了它写下的消息），之后再被看到已结束，朗读就算完整：页面渲染的是快照，很快结束的运行可能从未被看到处于运行中。发送失败的消息会解除朗读（`unsent`）。这样朗读的运行不保留音频：之后在其中某条回复上点「朗读」会重新向服务请求。

测试：`internal/piconf/piconf_test.go`、`internal/piconf/listmodels_test.go`、`internal/piconf/listparams_test.go`、`frontend/src/lib/fetched-params.test.ts`、`internal/piconf/configvalue_test.go`、`internal/piconf/speech_test.go`、`internal/piconf/speech_session_test.go`、`frontend/src/lib/speech.test.ts`、`frontend/src/lib/speech-player.test.ts`、`frontend/src/lib/speech-text.test.ts`、`frontend/src/lib/read-aloud.test.ts`、`frontend/src/lib/transcript-answer.test.ts`、`frontend/src/components/settings/VoiceSettings.test.ts`、`frontend/src/components/pi-config/ProviderModelFetch.test.ts`、`frontend/src/components/ui/combobox.test.ts`。

## MCP

`internal/mcp` 读取 `~/.brandy-agent/agent/mcp.json` 和项目 `.pi/mcp.json`。

- `List` 遵循工作区的有效信任状态（`trust.Trusted`，与 `piconf` 用同一个判断）。受信项目中，项目条目合并覆盖用户条目；项目条目只能覆盖 `enabled`、`exposure` 和 `toolExposure`。信任前，用户条目按 pi 实际运行的样子列出，每个项目条目单独成行并标记 `untrusted`，同名也不合并。绑定的 `MCP.List` 同时返回 `projectTrusted`。
- 信任前，项目写入（带 `local` 的 `Add`、`SetEnabled`、`Remove`）以 `ErrProjectUntrusted` 拒绝。MCP 对话框禁用「项目本地」选项和未受信行的控件，并说明原因。
- `.pi/mcp.json` 打开前必须不存在或是普通文件。项目写入会跟随符号链接（包括 `.pi` 目录），目标解析后不在工作区内即拒绝。个人 `mcp.json` 路径不做此检查，dotfile 符号链接照常可用。
- `Add` 拒绝重名，并写入简单条目。
- `SetEnabled` 只修改所选文件的 `enabled` 字段。
- `Remove` 从所选文件删除条目。
- 每次修改在持有 `mcp.json.lock` 期间读取、修改并写入文件（项目文件的锁在检查过的目标上），两次修改不会丢失其中一次。`writeConfig` 保留未知顶层字段，以 0600 权限原子写入。

测试：`internal/mcp/mcp_test.go`。

## 扩展与对话框

pi 发送 `extension_ui_request` 记录。Go 把它们作为 `extension-ui` 事件转发，不进入事件归约。

前端处理：

- `notify`：toast。
- `setStatus`：状态栏。
- `setWidget`：设置打开时的 widget 区域。
- `setTitle`：保存，但不显示。
- `set_editor_text`：输入框文本。
- `select`、`confirm`、`input`、`editor`：内联对话框。

对话框响应通过 `Agent.RespondUI` 返回。带超时的对话框在超时后从界面移除。已关闭会话的事件直接丢弃。

测试：`frontend/src/store/chat.test.ts`。

## 会话搜索与命令面板

`internal/sessions.Search` 扫描最近会话和活动分支。

- 先匹配标题。
- 列表记录的大小超过 2 MiB 的会话只匹配标题，不打开文件搜索正文。其他会话的正文搜索最多读取 2 MiB 加 1 字节，以检测文件是否增长到超限。文件超过 2 MiB 时，读到的部分无法确认活动叶，因此不返回正文匹配。
- 只有原始字节可能包含查询的会话才会解码（`rawFilter`）：转成小写的查询必须出现在会话字节中，这些字节转成小写后写入单独的缓冲区。解码读取原始字节，因此摘录保持原来的大小写。转小写逐个字符映射，所以只要匹配到的每个字符都按原样写出，解码文本中的匹配也是原始字节中的匹配。因此，查询含 `"`、`\`、控制字符（JSON 会转义它们）或 U+FFFD（无效字节和孤立代理项转义都解码为它）时不做过滤；会话中只要有其他字符的真实转义（`\/`、U+0020 及以上且不是代理项的 `\uXXXX` 转义，或转义的代理对；奇数个反斜杠之后的转义才是真实转义），就不经过滤直接解码。ASCII 查询只把 A–Z 转成小写，除非会话中有 U+212A 或 U+0130，这是 ASCII 之外仅有的两个转小写后落入 ASCII 的字符。
- 搜索在阶段之间及返回结果前检查请求的 context。构建会话列表时，搜索在读取目录、读取候选文件的元数据、扫描文件前缀、排序以及读取每个保留会话的标题前后检查取消。搜索还在每次读取标题尾部前后检查取消。已开始的读取可执行完毕，包括最多 1 MiB 的单次候选行读取。标题补全取消后，保留原有的前缀缓存。公开的 `List` 仍不支持取消。
- 每次读取正文最多 64 KiB，读取前检查取消。解码器在读取边界检查同一个 context。`rawFilter` 不在内部检查取消。检测到取消后，搜索返回 context 错误，不返回部分结果。
- 摘要读取按路径、cwd、mtime 和 size 缓存。
- `List` 在 `~/.brandy-agent/sessions/` 中按文件头的 cwd 筛选会话，不扫描终端 pi 的历史。

`CommandPalette` 防抖 180 ms，合并命令动作和会话命中。命令行来自 `app/commands.ts` 中的命令表（`paletteActions`，ADR-041）：与原生菜单和窗口快捷键执行的是同一批条目，按表中顺序排列，每行都经 `runCommand` 执行其命令。每次搜索都有一个 `AbortController`（`Sessions.search.with({ signal })`，与 `PiConfig.listModels` 相同）；新的查询、关闭面板或切换工作区都会中止它。调用方丢弃中止后才到达的结果。

测试：`internal/sessions/sessions_test.go`、`internal/sessions/search_test.go`、`frontend/src/components/CommandPalette.test.ts`。

## 设置与界面语言

`internal/settings` 把带版本的应用设置保存在 `~/.brandy-agent/settings.json`。首次初始化条件见[档案与数据所有权](architecture.zh.md#档案与数据所有权)。

- `merge` 填充缺失值，并迁移旧文件。
- 版本 2 增加 `sendOnEnter`；版本 1 文件保持 Enter 发送。
- `SetPreferences` 校验范围和语言值。
- 版本 8 增加 `companionsMigrated`。旧文件读取时它为 false，其中的 `companions` 列表原样保留，作为一次性迁移为伙伴文件的来源（见[伙伴](architecture.zh.md#伙伴)）。`Bootstrap` 不把该列表发给页面。
- `language` 取 `system`（默认）、`en` 或 `zh`。版本 7 增加 `system`。旧文件不论用户是否选过都会写入 `language`，所以 `merge` 保留它们当时显示的语言：`zh` 仍为 `zh`；`en`、缺失值或无效值变为 `en`。只有新档案（没有 `settings.json`）或选择「跟随系统」的用户才跟随操作系统。版本 7 文件中的无效值或缺失值按 `system` 读取。
- macOS 限制：mygo 的 `SetLocale` 把标签保存到应用自己的 `AppleLanguages` 偏好中，AppKit 和 WKWebView 只在启动时读取它，而 `SetLanguages` 在 macOS 上不做任何事。应用包声明了 `CFBundleLocalizations`（`en`、`zh-Hans`，在 `mygo.config.ts` 中设置，`CFBundleDevelopmentRegion` 为 `en`），因此 AppKit 和 WebKit 自己的文字（右键菜单、拼写检查、文件对话框，以及 AppKit 自己添加的菜单项：听写、表情与符号、服务子菜单、全屏和标签页菜单项）在语言变化后的下一次启动起跟随应用语言。在此之前它们保持旧语言，而页面、菜单栏和更新器已跟随新语言；在设置中切换语言后如此，在「跟随系统」下操作系统语言变化后也如此。声明语言也会让 brandy 出现在系统设置 → 通用 → 语言与地区的应用列表中；brandy 每次启动都向 `SetLocale` 传入明确的标签，所以它自己的设置优先于在那里为应用单独选择的语言。用户从未在系统设置中排列过语言时，mygo 回退到 `NSLocale.preferredLanguages`，其中包含 brandy 保存的标签，「跟随系统」因此保持上一次的结果。
- 旧版 brandy 把 `system` 视为无效值并显示英文。如果它随后保存任何设置，会以版本 7 写入 `en`，「跟随系统」的选择因此丢失，新版应用把 `en` 当作明确选择保留。
- `internal/app/language.go` 解析「跟随系统」：依次查看 `mygo.App.PreferredLanguages()`（macOS 系统设置中的顺序、Windows 显示语言、Linux 先 `LANGUAGE` 再 `LC_ALL`/`LC_MESSAGES`/`LANG`），第一个英文或中文标签决定结果。所有中文标签（包括繁体）都显示简体中文；两者都没有时显示英文。不读取地区和时区。
- `main.go` 在 `Run` 之前先调用 `mygo.App.SetLanguages("en", "zh-Hans")`，再调用 `ApplyLanguage`。`ApplyLanguage` 向 `SetLocale` 传入明确的标签，因此原生外壳、更新器窗口和页面的 `mygo-runtime` `locale()` 显示同一种语言。它在启动时和用户保存语言时运行，保存其他设置时不运行；操作系统语言的变化在下次启动时生效。
- 原生菜单：`menu.go` 构建菜单栏。执行页面命令的菜单项发出 `frontend/src/app/commands.ts` 命令表中的 id（ADR-041），`app/commands.test.ts` 保证这些菜单项的子菜单、英文标签和快捷键与表一致。brandy 自己的标签来自 `menuZh`，以英文标签为键；语言取 mygo 当前显示的语言（`App.Locale()`，经 `SystemLanguage` 映射），因此始终与角色菜单项一致。`WhenReady` 安装启动时的菜单；`mygo.App.OnLocaleChanged` 只在之后显示的语言变化时触发，用 `SetMenu` 重建菜单，更新菜单项的标签也随之更新。角色菜单项（编辑、窗口、退出、重新载入、缩放、全屏、关于、隐藏、服务）的标签来自 `main.go` 导入的 mygo zh-Hans 目录，它也翻译 mygo 的对话框按钮；语言变化时由 mygo 重新标注。在 macOS 上「帮助」菜单是 `RoleHelp`，AppKit 在两种语言下都保留搜索框；在 Windows 和 Linux 上它是普通标签。快捷键与语言无关。
- `Bootstrap` 发送 `language`（当前显示的语言）和 `systemLanguage`（「跟随系统」当前解析到的语言，用于设置中的标签）；`settings.language` 仍是保存的偏好。`renderRoot` 在首次渲染前应用外壳的 `locale()`，启动画面就已是正确的语言；`load()` 在 `setBoot` 之前应用 `language`。
- `app/use-app-boot.ts` 中的 `load()` 在绘制前应用 `--code-font-size` 和 `--ui-scale`。
- 代码区域使用 `--code-font-size`；body 使用 `--ui-scale`。
- 设置对话框有「通用」和「pi 配置」两个标签。pi 配置标签渲染 `PiConfigPanel`；启动检查用 `PiConfigDialog` 渲染同一个面板。

前端字典在 `frontend/src/lib/i18n.ts`。`t()` 在渲染时调用，参数类型是 `MessageKey`，没有中文条目的字符串无法通过类型检查。来自 pi 或 Go 的值经映射表得到键；表里没有的值原样显示。

项目名是项目路径的最后一段，由 `frontend/src/lib/paths.ts` 的 `pathName()` 得出；Go 只发送路径。

测试：`internal/settings/settings_test.go`、`internal/app/language_test.go`、`internal/app/service_test.go`、`menu_test.go`、`frontend/src/app/App.locale.test.ts`、`frontend/src/lib/i18n.test.ts`、`frontend/src/lib/i18n-coverage.test.ts`、`frontend/src/lib/paths.test.ts`、`frontend/src/lib/format.test.ts`。

## 更新与发布

mygo updater 窗口使用 GitHub Releases。`scripts/release.sh` 准备版本、CHANGELOG、tag、Release workflow、资产检查和发布。

Release notes 就是对应的 CHANGELOG 小节。脚本把它提取到临时文件，供 `gh release edit` 使用。

见[构建、签名与发布](release.zh.md)。

## 在哪里加测试

以下改动需要加测试：

- 会话解析、读取上限或缓存行为。
- 工具结果配对或会话记录渲染。
- 审批、信任或计划规则。
- 文件或路径边界。
- MCP 合并或写入。
- 可能丢失用户输入或泄漏进程的 store 状态。
- 设置迁移或校验。

命令和测试层见[测试](testing.zh.md)。
