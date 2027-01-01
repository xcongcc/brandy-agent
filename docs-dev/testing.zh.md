# 测试

[English](testing.md) | 简体中文

brandy 的测试分为六层：前端单元测试、bridge 测试、Go 测试、浏览器冒烟、真实 pi 测试和手工 QA。

完整门禁：

```sh
bun run check
```

只跑前端：

```sh
bun run test
bun run test:bridge
bun run check:web
bun run test:smoke
```

`bun run test:smoke` 不在 `bun run check` 和 pre-commit 钩子里：它需要 Google Chrome 和一个空闲端口，还要多花半分钟左右。CI 会跑它；改了界面后请自己跑一遍。见[浏览器冒烟](#浏览器冒烟)。

## 测试分层

| 层 | 命令 | 覆盖 |
|---|---|---|
| 前端单元 | `bun run test` | 会话状态、transcript、i18n、问题卡片、待办、子代理 |
| bridge | `bun run test:bridge` | 审批规则、计划模式、路径检查 |
| Go 单元 | `go test ./internal/... .` | 设置、信任、会话、MCP、pi 配置、文件、Git、认证、进程、菜单标签 |
| 发布脚本 | `sh scripts/test-release-verify.sh` | 用合成 draft 和桩 `gh` 测试 `scripts/release.sh` 的 draft 资产检查；`publish` 和建议版本对候选版本的处理 |
| 发布辅助脚本 | `bun test scripts/release-*.test.ts` | 包内许可声明、安装包载荷与更新归档的比对、Debian 和 rpm 元数据、发布资产的暂存与汇总（含更新公钥检查）、候选版本的更新说明 |
| 工作流 | `bun test scripts/workflows.test.ts` | action 固定到提交 SHA；发布等完整 CI 通过；更新私钥只出现在不跑 npm 代码的 `package.yml` 步骤；CI 用一次性密钥、不带 secret 打包；按每种模式运行签名步骤的脚本。内置的失败样例证明每条规则都能拦住对应的回退 |
| 依赖审计 | `bun test scripts/audit.test.ts` | 用扫描器替身验证审计脚本的锁文件范围匹配、过期条目、根锁文件和 Go 发现、扫描器错误 |
| Go 测试报告 | `bun test scripts/go-test-report.test.ts` | Windows 跳过检查：失败测试的输出、未登记和已失效的跳过、忽略包级跳过、某个包没有结果时不比较、名称含空格的子测试、构建标签文件清单 |
| Bun 版本固定 | `sh scripts/test-bun-version.sh` | 在注入了 `packageManager`、工作流或文档版本漂移的副本上测试 `scripts/check-bun-version.sh` |
| 浏览器冒烟 | `bun run test:smoke` | 在 Google Chrome 里打开 mock 页面：加载时没有控制台错误、切换对话、发送消息并等流式回复结束、用键盘执行命令面板命令、审批请求获得焦点并用键盘作答、用快捷键打开设置、英文切到中文、计划审阅（修改、按 Esc 保留草稿、备注、模型、批准、会话记录中的行）并对其对话框运行 axe、对起始页运行 axe |
| 真实 pi | `bun run test:real-pi` | 在固定的最低版本和最新已测 pi 上验证协议契约：Go 发送的每个 RPC 命令、`get_state` 字段、页面读取的事件字段、bridge 在真实会话中的行为 |
| 手工 QA | `bun run dev` | 界面、工具、审批、布局和跨平台行为 |

`bun run check` 还运行：

- Go 格式检查。
- Go build 和 vet。
- 在竞态检测下运行 Go 测试（`go test -race`，需要 C 编译器）。
- 发布脚本、发布辅助脚本、工作流、策略差异、Go 测试报告和依赖审计的测试。
- Bun 版本固定检查及其测试。
- Vite+ 格式、lint 和类型检查。
- 生产前端构建。
- 用户文档构建。

## 前端单元测试

配置在 `frontend/vitest.config.ts`。环境是 jsdom。测试文件位于 `frontend/src/**/*.test.ts`。

现有测试覆盖：

- `store/chat.test.ts`：发送失败恢复草稿、关闭启动中的会话、关闭后事件丢弃、对话框取消，新对话的草稿和权限模式保存在 store 中。同一会话延迟收到就绪状态时，已退出状态保持不变。以新会话重新打开对话后显示就绪状态。按文本、审批请求、退出的顺序应用事件后保留文本并清除对话框；用量未变（但是新对象）的工具调用增量不通知订阅者；超出早期事件上限而丢弃的事件计入接管后的会话，并记录一条 `console.warn`。流式的文本和思考增量以及 `tool_execution_start`/`update`/`end` 在 2,000 轮历史上读取的已结束条目数与 50 轮历史相同。
- `components/ErrorBoundary.test.ts`：子组件出错时显示兜底界面、同级内容照常渲染，重试和新数据可以恢复，第二次失败改用重新启动文案，每次捕获只记录一次，「复制详情」已脱敏，中文文案，以及 `DialogBoundary`（配置文案、复制的详情包含设置路径、Esc 关闭、重新打开时重试）。
- `components/AssistantMessage.test.ts`：工具卡片或 Markdown 块出错时，消息其余部分照常显示（该块退回为纯文本）。「复制」写入全部文本块的 Markdown 原文并提示成功，剪贴板拒绝时显示错误提示，没有时间和用量时仍显示页脚，常显示的时间排在隐藏的「复制」和用量之前、没有「复制」时也与回答左对齐，与用量信息一起在悬停或焦点位于消息内时显示（没有 `title`），输出中、折叠、仅图片和空白文本的消息不显示，中文文案。消息是一个 article，由写明「pi」和时间的二级标题命名（中英文），「复制」显示为「Copy」，名称为「Copy reply」。
- `components/SessionTranscript.test.ts`：用户消息「复制」写入文本并提示成功，剪贴板拒绝时以中英文显示错误提示。在 jsdom 中给行设定尺寸后测试在对话中查找：渲染窗口外的结果被渲染并标为当前，Enter 和 Shift+Enter 循环跳转，输入法 Enter 不跳转，结果在跳转后和停止输入片刻后播报而非每次按键播报，Esc 关闭查找栏、恢复焦点并先于窗口的 Esc 处理，流式更新保持当前结果和滚动位置，高亮不改变消息 DOM，中文计数和标签，以及在 2,000 行上每次按键只调用一次 `findInTranscript`。行经过 memo：对象未变的行不重新渲染，变化的行重新渲染，切换语言时已结束的行重新渲染（压缩和后台任务标签改为中文，统计用户行和助手行的渲染次数）。长对话：200 行和 2,000 行挂载的行数相同，最多为视口行数加两倍 overscan。语义（用 user-event）：用户消息是由标题命名为「You, <时间>」的 article，其操作名为「Copy message」和「Fork from here」（以及中文）；列表是名为「Messages」的区域，Tab 先到达它，再到第一条已渲染的消息；列表滚离其所在行后，获得焦点的「复制」按钮仍保持挂载和焦点，挂载行数至多比上限多一行，焦点离开后该行被释放；前面的行被移除时，按 id 找到持有焦点的行并保持焦点。隐藏的标题带 `select-none`。对话启动前丢失事件的提示在有消息和无消息时都显示，中英文均覆盖。
- `components/Markdown.test.ts`：streamdown 代码块按钮的名称取自 `t()`（「Copy code」「Download file」），并随语言切换。回复流式输出期间，已结束的代码块不再重新高亮，传给 `Streamdown` 的每个选项在相邻两次更新间保持同一对象（P-100）。测试逐帧推进动画帧，使匀速显示展示每次更新。
- `lib/stream-reveal.test.ts`：不用计时器测试匀速显示（ADR-036）：稳定的流在几帧内跟上已到达的内容；每 300 ms 一块、每块 1,200 字符时，每块分摊到两块之间的各帧显示，落后不超过约一块，且没有哪一帧显示整块；5,000 字符的积压能追上；不会拆开代理对。通过 hook：挂载时已有的文本立即显示，一块内容在多帧内显示，流结束时立即显示全部并停止帧循环；全部显示且没有新内容到达时（pi 中途退出、回复没有结束）帧循环也会停止，有新文本时再启动；减少动态效果时文本按到达的样子显示。
- `app/commands.test.ts`：命令表（ADR-041）的 id 唯一，每个命令都能从原生菜单、窗口按键或命令面板到达，每个标签和分组都有翻译；在 macOS、Windows 和 Linux 上没有两个快捷键匹配同一次按键，每个窗口快捷键执行自己的命令，macOS 的 Ctrl+字母保留给文本编辑，Mod+Shift+F 不是查找。它读取 `menu.go`：emit 菜单项与表中菜单命令的 id、子菜单、英文标签和快捷键一致，`menuZh` 与页面对每个标签的中文一致。`runCommand` 对每个命令都会调用上下文或 IPC，报告未知 id，模态对话框打开时不执行查找和回复跳转；模态守卫恰好只覆盖查找和两个回复跳转，「关闭会话」是唯一只由原生菜单处理按键的命令；命令面板行在支持与不支持登录、以及预览页下保持顺序，显示平台对应的提示，并经过同一守卫执行。
- `app/app-hooks.test.ts` 逐个挂载 App 外壳的 hook：`useProjectTrust` 在不需要决定时直接允许启动会话，只询问一次并按选择返回，对话框被关闭或保存失败时拒绝，并在对话框关闭后执行「检查信任」的 `after`；`useAppDialogs` 打开每个命令指定的对话框，只为 pi 正在运行的会话打开带关注点压缩和精简并保持该对话，pi 配置确认哈希从启动数据开始；`deleteSessionFiles` 关闭活动会话，并报告删除成功和失败的文件；`useCommandWiring` 执行原生菜单命令、窗口快捷键（不含由菜单负责的「关闭会话」按键）、查找和回复跳转信号，没有对话框时 Esc 停止运行，并且读到启动数据后才生成命令面板行。
- `app/App.streaming.test.ts` 挂载真实 App，打开侧边栏和变更面板并统计渲染次数：当前对话的文本增量每次都让转录区渲染，顶栏、侧边栏、输入区和变更面板都不渲染；后台对话的增量让它们全都不渲染（#25、#301）。
- `lib/transcript-search.test.ts`：在对话中查找的范围（以及不查找的思考、折叠前置文本、工具调用和压缩摘要）、大小写折叠、中文、Markdown 原文、跨格式的 DOM 范围、已结束的行只转换一次小写，工具更新后只有重建的行再次转换，以及内部滚动框滚动到结果。`lib/transcript-viewport.test.ts` 另外检查 `reveal()` 退出跟随模式；并由测试逐帧推进，检查跟随新输出时平滑滚动、每帧只写一次滚动位置且不越过底部，差距超过视口高度或开启减少动态效果时一帧到位，读者在平滑滚动期间上滚时（无论滚动事件先到还是后到）不会被拉回。`app/App.remount.test.ts` 用 Ctrl+F 打开查找，并检查其 Esc 不会停止运行中的对话。
- `components/DialogDockBoundary.test.ts`：无法渲染的审批面板仍可用「取消请求」回复 pi，请求到时仍会超时关闭，回退界面的「取消请求」把焦点还给输入框。
- `lib/ui-errors.test.ts` 和 `lib/support-report.test.ts`：引号内文本、JSON 片段、路径和 URL 的脱敏（相对路径保留），只保留组件名，重复合并，最多 20 条，以及报告格式。
- `app/root.test.ts`：根兜底界面显示期间 pi 事件仍进入 store，重试会重新挂载，事件只订阅一次。`app/App.remount.test.ts` 挂载真实的 App：根的重试之后，设置提示不重复，新对话草稿保留。
- `lib/transcript.test.ts`：工具调用配对、孤立工具结果、实时块、压缩条目、扩展消息，重新读取时把自动授权条目挂到工具卡片上。 上下文编辑标记其目标行，最新的编辑生效，追加的编辑与完整折叠结果一致。`lib/compaction-notices.test.ts`：pi 的压缩消息和原因的中英文文案。`components/SessionErrorBanner.test.ts`：其他错误显示「关闭」，回答和压缩错误显示「压缩上下文」和「关闭提示」，没有可压缩内容时不显示「压缩上下文」，以及「关闭提示」和「压缩上下文」后焦点移到输入框。删除消息：删除记录把一轮的行折叠成一组，在 pi 的编辑或之后的压缩使其不可撤销之前为待生效；恢复记录让行重新出现；被压缩进摘要的行带标记；相邻的删除各自折叠成一行并用一个 id 撤销；历史增长时只读取新追加的条目，直到其中出现删除记录、编辑或压缩；行未变化时，组和已压缩的行保持原对象。`components/DeletedMessages.test.ts`：「删除」按消息类型命名，在已压缩的行上为 `aria-disabled` 且不起作用；组展开后显示其中的行；「撤销」只在待生效且允许时显示，并恢复该组的条目；中文标题；确认框对一轮和一条回复的文案，包括不释放磁盘空间。`store/chat.test.ts` 通过 pi 保存的 id（按角色匹配）删除一条 live 回复，并在运行期间拒绝删除和撤销。
- `lib/transcript-folder.test.ts`：在 2,000 条目的历史上测试增量折叠。对每种事件（文本和思考增量、用户和助手的 `message_end`、`tool_execution_start`/`update`/`end`、toolResult 的 `message_end`、授权、扩展消息、`compaction_end`）统计条目和工具运行的读取次数，检查只有允许的行得到新对象，且结果等于 `foldEntries`。另外：切换到 id 相同的分支时所有行重新折叠，reset，相同输入返回同一结果（StrictMode），以及与完整折叠的带种子比较，覆盖 200 个各 60 个事件的随机序列（重复的调用 id、孤立结果、未知调用的运行、随机重新读取）。`store/session-reducer.test.ts` 检查折叠依赖的约定：追加事件保留之前的条目对象，工具事件保留其他工具运行。
- `lib/use-transcript-items.test.ts`：在 StrictMode 下，实时行和工具运行不变时 hook 仍显示每个新条目；没有会话后再次传入相同条目时，所有行重新折叠。
- `lib/plan-approval.test.ts`：只有计划模式开启、已发布计划回复且会话空闲（没有运行、提交、压缩、重试、对话框或排队消息）时才显示计划卡片。`components/PlanApprovalDock.test.ts`：区域名称、按钮顺序、中英文标签、不自动聚焦、只批准一次且等待期间所有按钮禁用、失败时显示错误提示并重新启用按钮、「继续规划」和「退出计划模式」；「批准并开始」或「退出计划模式」后卡片离开时焦点移到输入框，批准失败时焦点留在按钮上，焦点原本在别处时不移动。`components/SessionAnnouncer.test.ts`：打开对话或切换对话时不播报；新请求以标题和问题播报一次，重新渲染时不重复；「计划已就绪」「回复已完成」和「运行失败」只在状态转换时播报，从不按流式增量播报；每次播报先清空同一个区域，所以重复的消息会再次朗读；同一帧内的消息合并；中文文本。`store/chat.test.ts` 检查 `approvePlan` 发送 `/brandy-agent-plan approve <entryId>`、把审阅内容以 JSON 附加在后、在命令之前通过 `set_model` 切换到不同的模型，以及模型被拒绝、未得到确认（不再多弹一个提示，也不保存默认模型）或不在列表中时不发送任何东西。`lib/plan-approval.test.ts` 覆盖 `planText`、`planReview`（只发送有变化的内容）和 `approveCommand`；`components/PlanReviewDialog.test.ts` 覆盖第一个输入框获得焦点、未修改时以 `{}` 批准、修改、备注和模型选择、双击只批准一次且等待期间忽略 Esc、失败时保留对话框和草稿、禁用原因、Esc 把焦点还给「编辑计划…」、卡片已离开时焦点移到输入框、中文标签，以及按对话和计划保存的草稿（另一个对话的审阅不影响对话 A 的备注；只丢弃不再提供的计划的草稿）；`components/PlanApprovalDock.test.ts` 另外检查同一次渲染内双击只批准一次和「编辑计划…」按钮；`lib/transcript.test.ts` 和 `lib/transcript-search.test.ts` 检查已加载和实时的「计划已批准」标记、从消息 details 读出的带审阅批准的备注和修改后的计划，以及在两种语言下都能查找到标记和备注（不包括折叠的计划）。
- `lib/review.test.ts`：审查请求行读取桥接层发来的详情（审查内容、基准、文件数和截短数），拒绝格式错误的详情；结果只保留格式正确的问题，没有结论的 `done` 变为 `invalid`；加载的和实时的请求消息、结果条目映射为 `review-request` 和 `review-result` 行，从不显示模型输入。`components/RightPanel.test.ts`（审查）：对话框打开时焦点在「审查内容」上，发送会话 id、审查内容和去掉首尾空白的基准；Go 的拒绝作为警示留在对话框中；差异被截短时给出警告；没有对话、运行进行中或基准为空时禁用「开始审查」；只有尚未运行的审查才提供「取消审查」。
- `lib/reply-jump.test.ts`：回复跳转点（用户消息或已批准计划之后的第一个助手行或工具行；用户消息不是跳转点；跨压缩或说明行仍是一个跳转点；从一轮中间开始的页面）以及按偏移选择目标（视图所在回复的开头、下方的下一条、亚像素偏移、第一条之前不动、最后一条之后或无法滚到顶部的回复回到最新输出、已在底部不动）。`components/SessionTranscript.test.ts` 用固定行高测试回复跳转：「上一条」退出跟随，「下一条」越过最后一条后重新跟随；能到达渲染窗口之外的回复；焦点在输入框时不动，在列表中时移到回复；在已加载的第一条回复之前按「上一条」只加载一次更早的一页；挂载前的跳转请求被忽略。`components/SessionAnnouncer.test.ts` 读出每条提示（重复的也读），不读切换对话之前的提示。`app/commands.test.ts` 和 `menu_test.go` 保证 `Mod+[`、`Mod+]` 与「会话」菜单快捷键一致。`components/CommandPalette.test.ts` 检查 `afterClose` 条目在面板离开页面之后才执行；`app/App.remount.test.ts` 从命令面板执行「在对话中查找…」和「上一条回复」：单独打开面板时会打开查找并跳转，在设置对话框之上时都不执行。
- `components/DialogDock.test.ts`：结构化审批请求的渲染和翻译（风险与底线代码、每种 AI 判断说明、模型理由按文本显示），选项以协议值回答；没有标记的 Allow once/Deny select 或损坏的标记按普通问题显示。键盘和焦点（使用 `@testing-library/user-event`）：请求是以标题命名、以请求内容描述的区域；选项是以问题命名的组，序号为 `aria-hidden`；焦点在 `body` 上时到达的请求聚焦自身而不是选项，随后的 Enter 或空格不作回答；输入框有焦点时到达的请求不移动焦点（输入请求也是如此），需要获得焦点的文本请求聚焦其输入框；回答后焦点移到下一个请求或输入框，之后的请求会再次获得焦点，除非用户在输入框中输入过或移动了焦点；Esc 把焦点移到输入框，请求保持等待，窗口处理函数收到的事件已阻止默认行为；输入法组合中的 Esc 不起作用。
- `components/dialog-focus-return.test.ts`：从有焦点的输入框打开的命令面板、模型选择器和重命名对话框聚焦其输入框，按 Esc 后把焦点还给输入框；对话框打开时到达的请求，若之前焦点在 `body` 上，则在 Esc 关闭对话框后获得焦点，若对话框由输入框打开则焦点留在输入框；源码守卫拒绝在渲染 `DialogSurface` 的文件中使用 `autoFocus`（P-092）。
- `app/App.focus.test.ts` 挂载真实 App：交互坞中的 Esc 让请求保持等待、运行继续，并把焦点移到输入框；打开或切换对话不播报，当前对话中结束的运行会播报；「从这里分叉」把焦点移到输入框；覆盖式侧边栏打开时聚焦树的 Tab 停靠点，用 `⌘B` 关闭时焦点回到其开关按钮，在其中作出选择后焦点移到输入框；停靠的侧边栏中，打开的对话的会话换了新键时，其行保持焦点；右侧面板 sheet 打开时聚焦选中的标签。后台对话收到文本增量时，当前对话保留焦点和草稿，侧边栏不会重建后台对话的行数据，也完全不渲染，所以已保存对话的相对时间保持不变，直到下一次渲染才按时钟显示。后台对话运行中改名会更新标题，运行结束会更新状态，两者都不会替换该行。
- `components/Sidebar.test.ts`（用 `user-event` 模拟键盘）：树和每一项通过 `aria-labelledby` 以标题命名，层级、`aria-expanded`、`aria-current`，展开箭头、垃圾桶、复选框和附注文字为 `aria-hidden` 且不在 Tab 顺序中；只有一个 Tab 停靠点，从打开的对话开始并记住上次的项；上、下、Home 和 End；左右键展开、收起，并在项目和其对话之间移动；Enter 和空格打开对话或选中项目；Delete 和 Backspace 删除对话，在项目上不起作用，删除的对话离开树后焦点移到相邻项；选择模式下有 `aria-multiselectable`，空格切换 `aria-checked`，Delete 不起作用；从搜索框按下键进入树；无匹配时的状态文字；打开的对话的会话换了新键时仍保持焦点。`lib/use-roving-tree.test.ts` 是按键到移动的对照表。
- `components/dialog-focus-return.test.ts` 还检查：输入了查询、有高亮行时，按一次 Esc 即关闭命令面板，并把焦点还给输入框。
- `components/ToolCard.test.ts`：「已自动授权」标记位于标题按钮之外，中英文。用 user-event：Tab 到达标题，Enter 和空格切换 `aria-expanded`，`aria-controls` 指向显示出来的内容；隐藏的状态文字读作运行中、失败或已完成（以及中文）；没有可展开内容的卡片没有按钮，也不是 Tab 停靠点；「展开全部」和「收起」为输出提供 `aria-expanded`。状态文字带 `select-none`；已停止的消息中仍无结果的调用读作「已停止」，没有加载动画。`AssistantMessage.test.ts` 检查已中止和出错的消息把 `stopped` 传给工具卡片。
- `components/ExtensionStatusRail.test.ts`：状态组成带名称的列表（仅在有状态时渲染），每条状态是 Tab 停靠点且位于 widget 开关之前，名称和共享工具提示都含来源与完整内容，没有 `title`，开关的 `aria-expanded`/`aria-controls`，中文名称。
- `components/ui/focus-ring.test.ts`：共享控件（包括「思考」触发按钮、按钮形式的 BubbleContent、附件条及其移除按钮）保留全局外框；没有类名字符串去除外框（包括变体前缀之后）又自绘 `focus-visible:outline-*` 或 `focus-visible:ring-*`，也没有半透明焦点阴影（`ring-*/NN`）。
- `components/ui/autocomplete.test.ts`：在 jsdom 中测试自由文本 Autocomplete：组合框 ARIA 且焦点留在输入框，打开时显示全部建议，输入即过滤、无匹配时不显示列表，Enter 和 Tab 保留自定义值，Enter 和点击提交建议，Escape 关闭列表时不清空、不传到外层对话框，列表关闭时保留文本并关闭对话框，输入法确认用的 Enter 不提交。`components/ui/combobox.test.ts` 对 `Combobox` 做同样的输入法 Enter 检查。
- `components/ui/dialog-inputs.test.ts`：用 TypeScript 编译器 API 解析组件，在 `ui/field.tsx` 和 `Composer.tsx` 之外的组件中拒绝原生文本类 `<input>` 和 `<textarea>`，并在所有组件中拒绝 `<datalist>` 和 `list=` 属性。它还借助类型检查器在所有组件中拒绝 React 传给 HTML 元素的 `title` 属性，以及值必定设置 `title` 的展开属性（带必填 `title` 的对象字面量或常量）；检查器把这个属性解析到 React 的 DOM 类型，组件自己的 `title` 属性（如 FormSection 的标题）解析到该组件，不受影响。它拒绝解析为浏览器 `alert`、`confirm` 或 `prompt` 的调用，无论是直接调用还是成员调用（`window.confirm`、`globalThis.prompt`）；pi 配置面板自己的 `confirm` 不受影响。原生 `<select>`、`<option>`、复选框和单选框按标签名拒绝。在 `components/settings/` 和 `components/pi-config/` 中拒绝原生 `<label>`，这些目录里的控件用 `Field`、`StackedField`、`InlineField` 或 `CheckboxField` 标注。`components/ui/__fixtures__/native-ui.tsx` 在 TypeScript 程序中、但被 `frontendSources` 跳过，其中每种违规各有一例，测试要求每一例都被报出，因此类型解析的变化不会让规则悄悄全部通过。不覆盖：组件转发的、`title` 为可选的 props（改由调用方检查）、通过别名（`const ask = window.confirm`）或下标访问（`window["prompt"]()`）调用的对话框函数，以及只在运行时才有的值。`MCPDialog.test.ts`、`pi-config/ProviderForm.test.ts`、`ModelPickerDialog.test.ts` 检查对话框字段都有名称，且与示例占位符不同（中英文）。
- `lib/i18n.test.ts`：翻译回退和插值、操作系统语言标签的规则（`localeOf`）和外壳语言的启动应用（`initShellLocale`）。`app/App.locale.test.ts` 在中文外壳中挂载真实的 App，检查从启动画面到第一帧启动后界面都没有绘制过英文。`lib/mock.test.ts`：预览中的「跟随系统」跟随浏览器的语言。
- `lib/i18n-coverage.test.ts`：字典的源码守卫（没有未使用的条目、占位符一致、没有手写语言分支、可访问名称、`alt`、`title` 和占位提示中没有英文字面量）。
- `lib/paths.test.ts`：`pathName` 处理 Windows 路径（盘符根、UNC 根、`\\?\` 根、两种分隔符）和 POSIX 路径；另有守卫禁止手写按 `/` 切分路径。
- `lib/format.test.ts`：英文和中文的相对时间。
- `lib/questions.test.ts`：问题参数解析和答案匹配。
- `lib/todos.test.ts`：待办状态提取。
- `lib/subagents.test.ts`：子代理调用和结果配对。

新增测试时：

- 在行为边界测试，不只测试实现。
- 用 mock 隔离 IPC。
- 测试失败路径和数据丢失路径。
- 新测试必须在行为破坏时失败。

`components/RightPanel.test.ts` 在模拟的 IPC 边界上挂载右侧面板，验证切换项目会关闭待确认的还原且不执行还原，下一个项目加载中或加载失败时不显示上一个项目的行，迟到的响应被忽略，当前标签保持不变。标签是只有一个 Tab 停靠点的标签列表，面板以选中的标签命名；方向键移动焦点并循环但不选中，Enter 和空格选中，Home 到第一个标签。还验证「文件」标签列出前 300 个文件并给出提示，能通过搜索找到并打开第 300 个之后的文件，忽略旧查询的结果，并能显示搜索失败、无结果和结果被截断的提示。「显示」相关测试验证按钮文字、预览和 diff 对话框拼接出的路径，以及失败时的错误提示。

`components/Composer.test.ts` 在 jsdom 中挂载聊天输入框，验证输入法确认用的 Enter 不发送消息、不选中建议。`CommandPalette.test.ts` 和 `pi-config/PathForm.test.ts`（路径输入）对对话框字段做同样的检查（命令面板还检查组合框、带标题的分组、不是 Tab 停靠点的选项、`aria-activedescendant` 按显示顺序跟随方向键、点击某行，以及停止输入片刻后播报结果数），`lib/ime.test.ts` 覆盖两种输入法信号。测试派发的是合成事件；原生输入法行为须在桌面窗口验证。

`components/PiConfigDialog.test.ts` 还挂载配置面板，并控制移除请求的完成时机。测试验证移除请求不会重复提交，失败后可以重试，关闭对话框不会取消正在执行的移除请求。焦点返回仍存在且未禁用的发起按钮；按钮被禁用或已移除时，焦点移到对应区块的标题（`pi-config/use-removal.test.ts` 单独覆盖这一选择）。它还在嵌入的面板中切换分区，验证未保存的技能和扩展路径、技能搜索、包来源、提供商草稿以及已加载的默认值都会保留，且不会重新读取。`lib/use-save-action.test.ts` 覆盖共享的保存状态（写入期间忙碌、错误提示及其映射），`settings/sections.test.ts` 覆盖设置搜索（标签、英文和界面语言的关键词、别名）。

## bridge 测试

文件：`internal/bridge/bridge.test.ts`。

使用 Bun 测试和假的 `ExtensionAPI`。覆盖：

- 破坏性命令会触发审批。
- 计划模式阻止 `mkdir` 和 `git push`，放行命中只在文字中的搜索或 echo。
- 批准计划：计划模式下的运行把回复发布为 `brandy-agent:plan-candidate`，新运行开始时清除；用该 id 批准会恢复工具、追加 `{plan:false}`，并以 `triggerTurn` 发送一条 `brandy-agent-plan-execute` 消息；重复批准不做任何事；过期的 id（更新的回复、尚未回复的意见、`!bash` 消息）或缺少 id 只发出警告并保持计划模式；回复之后有其他扩展的自定义消息时仍提供计划；批准后运行遇到模型错误时计划模式保持关闭、工具已恢复且不提供计划，运行未能开始（没有执行消息）时重新打开会话不进入计划模式、不提供计划、也不写入；`planReply` 排除出错、中止、长度截断、工具调用和空文本的回复，排除回复之后有计划条目或批准记录的情况，也排除在普通回复之后才开启计划模式的情况；恢复计划中的会话不追加条目且仍阻止编辑；切换开关会清除提供的计划，该回复不会再次出现；切换到回复来自普通模式的分支时不提供计划。计划审阅：带审阅 JSON 的批准只发送一条 execute 消息，其内容（`executePrompt`）和 `details` 带有去除首尾空白的计划和备注，之前的条目都不变；空的或空白的审阅等同普通批准；不是只含字符串 `plan` 和 `notes` 的对象（包括带有其他键）的 JSON 会提示 `PLAN_REVIEW_INVALID`，并保持计划模式和所提供的计划；重复的带审阅批准只发送一条消息。
- 审查模式（ADR-044）：只有 Go 发来的 `start <json>` 能开始审查，正在审查或 JSON 有误时拒绝再开始；请求消息在随机标记之间携带差异，详情中不含差异；活动工具是只读集合加结论工具，结论工具在审查以外不活动且被阻止；审查期间 `edit`、`write`、`multi_edit`、扩展工具以及会修改的 `bash` 和 PowerShell 命令 直接被阻止，不弹对话框，只读调用在默认模式下照常询问；有效结论记录 `done`，同一批次中的下一个调用仍被阻止；三次无效结论记录 `invalid` 及原因；没有结论的运行记录 `missing`，空闲时取消记录 `cancelled`；工具只在 `agent_settled` 时恢复；已保存的授权（ADR-043）不会让审查模式或计划模式阻止的命令运行。含双向覆盖、零宽或其他格式字符以及 C1 控制字符的结论文字会被拒绝；模型输入把 skipped 的未跟踪文件与大小限制分开说明。`internal/agent/review_test.go` 覆盖 `isReviewCommand`（包括前导空白）和 `Prompt` 拒绝该命令。`validateVerdict` 拒绝未知或缺少的键、错误类型、控制字符、不是所示文件的路径（其他文件、`b/` 前缀、`../etc/passwd`、`constructor`）、不在任何所示代码块中或超出代码块的行、没有行的二进制文件、`endLine` 小于 `line`、带错误级问题的 `approve`、没有错误级问题的 `request_changes`，过长的字段，以及超过十条的原因；`parseReviewRequest` 拒绝每一种格式错误的请求字段。
- `../` 和 `$HOME` 路径会触发工作区检查。
- 敏感文件会触发审批，例如 `.env`、SSH 私钥和 `auth.json`。
- `read`、`grep`、`find`、`ls` 访问敏感路径、凭据目录或使用敏感 `grep` glob 时询问，没有界面时阻止。工作区读取和工作区外的技能文件不询问。测试只检查工具输入，不读取这些路径。
- 权限模式：启动、恢复和重新加载时，已保存的模式优先于环境变量中的默认值；模式条目只在第一次提示时追加；命令切换并保存模式，审批对话框打开时也一样（该对话框仍决定它那一次调用）；无效值和关闭的开关不做任何改变；会话树导航保持模式；分叉和克隆只从匹配的 `previousSessionFile` 继承模式；完全权限跳过询问，但计划模式仍会拦截；开关关闭或取值未知时从不询问。
- 审批策略（`createPolicy`）：风险代码和底线代码的表驱动用例，检查全部规则和全部路径片段（复合命令如 `rm -rf tmp; curl x|sh`、`npm i x && cat ~/.ssh/id_rsa`，强制推送，PowerShell `iex (irm …)`、RunAs，以及 `Set-Content`/`Remove-Item` 的 POSIX 目标），并注入 `path.win32` 检查同样的规则（`C:\x`、`\\server\share`、`..\other`、`~\.ssh`、`$env:USERPROFILE\.ssh`）。`shell word rules` 覆盖 shell 单词解析（保留字、包装命令及其选项、注释、here-doc、续行、按文字参数例外重新读取的引号代码、`cmd /c`）、#71 的漏判和误报在默认权限与自动授权下的表现、保持静默的无害命令、现在静默的命令的完整清单及各自去掉的代码和每处去掉的命中所给的证据、必须继续询问的全部审查输入、反例输入（同样的文字出现在复合命令中、包装命令或赋值之后，或由文字命令自身的选项执行，如 `printf -v` 和 `rg --hostname-bin`）以及每个执行字符串参数的程序配上每条文字参数规则（都写明代码）、`git checkout`/`git switch` 表（不带分支选项的 checkout 参数会询问）、git 长选项缩写、#113 的用例（带 `--pre`、`--pre-glob`、`--hostname-bin` 的 `rg` 给出 `destructive:option_runs_program`，这些选项指定的提权程序，`git stash drop`/`clear` 询问，以及保持静默的 stash、rebase、amend、`branch -D`/`-f`、`tag -d` 用例）、`TEXT_OUTSIDE` 表（带工作区外路径的文字命令保留 `outside_write` 底线）、异常和超大输入，以及计划模式：`PLAN_READS` 必须放行，`PLAN_BLOCKS` 必须拦截（各种重定向形式，包括 `>|f`、`>&f`、`<>f`、`{fd}>f`，对照 `2>&1`、`>&-` 这类描述符复制；命令中任意位置的文件命令），并且默认权限标记为破坏性的每个语料输入，计划模式都必须拦截。#117 和 #118 加入 Windows bash 命令名用例（`WINDOWS_BASH_ADDED` 写明精确底线，`WINDOWS_BASH_KEEP` 检查折叠后的包装命令中带引号的单词仍按代码读取，`POSIX_NAMES` 在 Linux 上保持静默）、写入表中每个程序的计划模式用例及其只读形式（`WRITER_BLOCKS` 和 `WRITER_READS`，并入 `PLAN_BLOCKS` 和 `PLAN_READS`），以及经 bridge 以 `platform: "win32"` 运行的 Windows 计划模式用例（`WINDOWS_PLAN_BLOCKS`、`WINDOWS_PLAN_READS`）；`WRITE_CORES` 把它们全部放到生成语料的每个前缀下。#119 加入经 bridge 以 PowerShell 工具和 `platform: "win32"` 运行的 PowerShell 计划模式用例（`POWERSHELL_PLAN_BLOCKS`、`POWERSHELL_PLAN_READS`，覆盖 cmdlet、别名、`-WhatIf`、Windows 程序、纯文字和空设备），每个拦截用例还要放到每个 PowerShell 前缀下（`POWERSHELL_PREFIXES`）；以及在两个平台上运行的 bash 空设备用例（`NULL_SINK_READS`、`NULL_SINK_BLOCKS`）；`windowsCorpus` 和 `bashCorpus` 包含它们。这些表在 `internal/bridge/testdata/policy-corpus.ts` 中。#334 增加按解析结果判断的命令规则：`QUOTED_COMMANDS`（引号、转义、读不出的程序名或子命令、包装命令、运行器、复合命令，以及其他读取程序名的规则，风险和底线都精确断言）、`MACHINE_COMMANDS`（改动整台机器的包命令和移除别名，两个 shell 工具上精确断言风险）、`PACKAGE_SILENT`（保持静默的读取、脚本、选项值和包名）、`PACKAGE_AFTER_DASHES`（`--` 之后的单词保持询问）、`GROUP_COMMANDS` 与 `UNDECODED_COMMANDS`（PowerShell 组后面的单词、带反斜杠的 `$'…'`、行尾的程序名保持询问）、`POWERSHELL_PACKAGE_SILENT`（`foreach` 头部和读取保持静默，计划模式也放行），以及 `POWERSHELL_COMMANDS`（以 `platform: "win32"` 分类，并经 bridge 询问）；第一、第二和最后一张表的每一行还在 `saved grants` 中断言不可保存，`reads long package commands in linear time` 为 64 KB 输入设了上限。`bashCorpus` 和 `windowsCorpus` 包含这些表。`no regression from main` 在记录的命令和生成的语料上同时运行冻结的旧策略（`internal/bridge/testdata/policy-<sha>.ts`）和当前策略，main 的代码在没有允许的证据种类时丢失就失败；对照文件只能按 P-081 的方法更新。`scripts/policy-diff.ts` 列出两个策略模块之间代码不同的全部语料输入，供 PR 列出差异；`scripts/policy-diff.test.ts`（由 `scripts/check.sh` 运行）用替身策略检查它。
- 自动授权（假模型，不耗真实 token，除注入的 5 ms 超时外不等待）：放行后执行调用并追加一条 `brandy-agent-approval` 自定义条目；请求参数（512 token、推理余量、不缓存、判断提示词）；判断输入（命令或 JSON 输入、风险代码、工作区、操作系统、去掉图片的最后一条用户文字）；底线调用和编辑内容不会发给模型；询问、中/高风险的放行、格式不对的回答、错误、`length`、空回答、抛出异常、没有模型、超时都附各自说明询问；运行被停止时在判断前、判断中、判断后都返回 `Cancelled.` 且不弹对话框；超过 2 KB 的命令（ASCII 和中文）以 `too_long` 询问，恰好 2 KB 仍会判断；3 KB 的 ASCII 或中文用户消息在字符边界截到 1 KB 并标注；命中缓存时追加 `cached: true` 条目且不算用户 grant；切换模式和会话启动清空 AI 放行；相同调用共用一次判断；切换模式后才完成的判断执行其调用但不进缓存；打开的对话框在切换后保留；默认权限从不调用模型；没有 UI 时只有 AI 放行的调用执行。严格回答解析和 `capUtf8` 有各自的表。
- 自动生成标题，使用由测试决定结果的假 `ctx.modelRegistry.streamSimple`：第一次运行结束后调用一次并 `setSessionName` 一次，且不阻塞处理函数；普通模型与推理模型的调用参数；只发送第一条用户文字和最后一条助手文字，各截至 1,500 个码点；失败后也只尝试一次；被中止的运行或缺少任一段文字的运行等待下一次；恢复、重新加载、分叉、已命名（含已清空）和关闭开关的会话从不生成；调用期间改名或关闭会话会中止调用且不写入，名称不经事件出现时也一样；各类失败都不提示；`cleanTitle` 表；`callModelOnce` 的超时和调用方中止，提供商不理会信号时也一样。

bridge 运行在 pi 进程中。测试必须使用假的 `pi` 对象，不能加载真实 pi。

## Go 测试

按包运行：

```sh
go test ./internal/...
```

主要覆盖：

- `app`：审批开关表（`GuardGate`：关闭、检测到其他防护、强制启用；模式不会关闭开关）、`SetPreferences` 对权限模式的校验和 `autoTitle`、项目路径规范化、最近项目去重，以及 pi 解析（切换到不兼容或不存在的 pi 后拒绝新会话和登录、不回退，已运行会话不受影响，过期探测不生效，首次发现尚未完成时取消正在等待的启动，不会创建进程；发现完成后，新的解析调用返回预期路径和版本）。`TestStartCancelsDuringFirstDiscovery` 使用预设的发现结果，不运行 `pi --version`，也不启动 RPC 子进程。
- `auth`：pty 输入、输出和退出；用假终端覆盖 Windows 与 Unix 的关闭和排空顺序、取消与关闭应用（先关闭后强制结束、强制结束兜底、退出事件后不再有输出、关闭之后且在退出事件之前调用 `finish(true)`（排空超时也一样）、正常退出时调用 `finish(false)`、`finish` 失败写进退出报告）、用假作业覆盖作业清理（进程在被结束前自行退出时留下的子进程、被复用的 ID、GUI 进程和已退出进程不占轮次、轮次上限、不退出的进程、只报告仍在作业中的进程的打开失败）、Windows 环境块、启动前占用登录槽位，以及有无 ConPTY 时的 `Supported`。
- `files`：文件排序、符号链接边界；不受信仓库通过遍历列出文件，不启动 git（放在 `PATH` 最前的 git 会记录任何调用），列表缓存按是否由 git 列出区分。
- `gitx`：状态解析（含工作区重命名）、重命名统计、diff、绑定单个字面文件的还原及对未跟踪/新增/重命名路径的拒绝、子目录工作区、未跟踪文件的有界读取（指向仓库外的链接、`/dev/zero`、FIFO）、在真实仓库中按代码块暂存、取消暂存和丢弃（略去代码块时的行号平移、文件有任何变化后 id 过期、二进制、新建、删除、重命名、子模块、符号链接、冲突和权限变化的文件、带或不带 `core.autocrlf` 的 CRLF、末尾没有换行、尚无提交的分支，以及会改变补丁格式的 diff 和 apply 配置）、只提交暂存区并使用仓库身份且保留 `#` 行的提交、各种拒绝（空白提交信息、没有暂存内容、合并进行中、缺少身份、`commit.gpgSign`）、工作树生命周期、脏工作树移除、不受信仓库和非仓库中不运行 git、每条命令的加固参数和环境、参数记录器，以及唯一的 git 入口。审查（`review_test.go`）：在真实仓库中覆盖未提交、已暂存（包括第一次提交之前）和分支三种审查内容、未跟踪的文本文件、每个代码块的行范围、带引号的路径、在最后一个完整代码块之后截短并列出略去的文件、超出上限之后的未跟踪文件只列出不读取、二进制未跟踪文件计为 skipped 而不是截短、指向被忽略的 `.env` 和 `.git/config` 的未跟踪符号链接只显示链接文字而不含其内容、没有更改、从不运行的 textconv 驱动，以及完全不启动 git 的基准（以 `-` 开头、`--output=<file>`、空白、控制字符、过长）或经 `rev-parse --verify --end-of-options` 核实的基准。
- `atomicfile`：替换和创建、失败时保留原文件且不留临时文件、任意 umask 下权限准确、符号链接策略、锁互斥、接管过期锁、锁等待超时、同一进程的写入者排队超过等待时限、释放被拒绝后重试，以及 Windows 上仍在删除中的锁（等待它释放；整个等待期后仍被拒绝时返回访问错误，而不是 `ErrLocked`）。
- `mcp`：合并、覆盖、添加、启用、删除、未知字段保留、重名拒绝、并发修改、项目锁位于检查过的目标、个人文件私有。
- `piconf`：pi 设置和提供商读取、密钥脱敏、原子写入、未知字段保留、技能发现、损坏文件的写入拒绝、用解析出的 pi 列出模型、保留 `settings.json` 的权限（包括经链接）、并发保存提供商。`models_edit_test.go` 用 `testdata/models-edit` 中的样例覆盖编辑规则：对含有 pi 接受的所有字段的文件未修改就保存，结果逐字节相同且文件未被替换（inode 和 mtime 不变）；思考级别的原地修改黄金文件（包括 CRLF）；重命名（保留字段、用旧 id 新建模型、互换、重命名并修改）；条目已变化时拒绝保存；以及校验表。`go test ./internal/piconf -update` 重写黄金文件。`ListModels` 只针对 `httptest` 服务器运行：两种 API 格式、Anthropic 翻页及其页数、大小和 ID 上限、pi 的 `$NAME` 规则（`configvalue_test.go`）、不得运行的 `!command`、已保存的密钥和请求头只用于已保存的源（其他主机、端口、协议、子域名、末尾点号）、用户信息、同源重定向和被拒绝的重定向、pi 的代理选择（大小写混合的表和记录请求的代理）、通过 `NODE_EXTRA_CA_CERTS` 的 TLS、超时、取消以及每种 HTTP 问题。`listparams_test.go` 覆盖声明参数表（OpenAI、带 `top_provider` 和 `null` 输出的 OpenRouter、Groq、vLLM、Anthropic `capabilities`、capabilities 列表、字符串、布尔值、负数、小数、指数、过大和过长的数字、优先级、结构不符），声明的输入模态（`modalities.input`、`architecture.input_modalities`、`supports_vision`、错误形状和纯文本声明），以及回显密钥的问题值会被丢弃。`TestListModelsNeverRevealsSecrets` 让一个在响应体、`WWW-Authenticate` 和重定向 `Location` 中回显密钥和请求头的服务器跑遍所有结果，确认密钥、其转义形式、用户信息和查询串都不会出现在结果、错误或日志中。
- `piconf` 语音合成（`speech_test.go`，针对本地服务器）：标准请求体和路径、默认语速不发送、声明的采样率、首次读到奇数字节时仍按完整采样分块、按类型和按 `RIFF`/`ID3` 文件头识别 MP3 与 WAV、非音频和空应答、PCM 与编码音频的大小上限、文字长度边界、密钥变量（已设置、未设置、不是变量名的值）、无密钥仅限回环地址、无效地址、提供商已存的密钥和请求头（忽略草稿中的地址）、Anthropic 和不存在的提供商、脱敏后的 HTTP 问题、卡住的响应体、取消、页面停止接收，以及各种音色列表格式并丢弃回显的密钥。`settings` 覆盖语音默认值、加载时的规范化、被拒绝的 `keyEnv` 取值和往返读写。
- `piconf` 语音会话（`speech_session_test.go`，针对一个形如 codec.cpp 的本地服务器）：打开时先查询能力并绑定音色；服务没有该接口、应答 `sessions: false`、应答 405、应答不是 JSON、会话数已满、返回的 ID 不是单个路径段时都没有会话；能力查询得到 503、429、502 或服务不可达时不当作「没有会话」，服务恢复后下一次调用即可找到会话；连接不可用时不发送任何请求；一轮不带音色也不带用户文字，并从事件中按完整采样输出；出声前被拒绝、会话不存在、出声后的错误事件、没有 `speech.audio.done` 就结束的流、没有音频的完成事件、不是 base64 的音频，都是 `speech_session`；密钥被拒绝仍是 `unauthorized`；不是 ID 的会话值在发出请求之前被拒绝；关闭时先取消，服务应答 409 时重复删除，并在有限次数后放弃。
- `piinfo`：版本解析、支持范围、路径发现，以及后台子进程占用输出时版本探测仍能返回。
- `sessions`：活动分支、嵌套子代理排除、搜索、摘要缓存刷新。
- `settings`：版本 6 之前的文件把 `autoTitle` 读为开启，版本 6 保留已保存的值，保存的 `ask` 策略按 `smart` 读取、默认值、损坏文件备份（启动时和运行中；修改被拒绝或写入失败时损坏文件留在原处）、拒绝覆盖无法读取的文件及其恢复、同一文件上的两个存储、并发保存、迁移、校验、快照隔离。
- `trust`：资源检测、祖先 `.agents/skills`、用户全局技能排除、pi 信任记录，没有资源的文件夹、pi 上级目录和资源变化时的 `GitAllowed`，没有资源的文件夹的 pi 资源字段保持不变，以及工作树信任继承。
- `workspace`：不运行 git 的仓库查找（`.git` 目录和文件、`commondir`、裸仓库、嵌套目录、伪装和无效的层级、HEAD 的各种形式、不可访问的 `objects`），并与 git 创建的仓库对照。
- `agent`：bridge 环境变量（`BRANDY_AGENT_GUARD` 开关、来自请求或设置默认值的 `BRANDY_AGENT_PERMISSION_MODE`，以及来自设置的 `BRANDY_AGENT_AUTO_TITLE`）、恢复会话时或取值未知时拒绝指定模式、增量合并（测试用自己的 tick 通道结束合并窗口，不用 16 ms 定时器）、记录读取上限、进程读写（退出前的响应和诊断、后代进程持有管道时的退出、写入阻塞到命令期限时被杀、被取消的阻塞写入仍占着写入槽并在其期限被杀而排队写入按自身期限结束（`TestStalledWriteClosesSessionAtItsDeadline`、`TestQueuedWriteHonorsItsOwnDeadline`）、命令期限在帧编码完成后才开始，在 `process` 中和经 `Manager` 都如此（`TestCommandDeadlineStartsAfterEncoding`、`TestManagerCommandDeadlineStartsAfterEncoding`）、被阻塞检查杀掉而中断的写入报告阻塞（`TestStallKillReportsStallToWriter`）、含超长行的 stderr 洪泛不让 pi 卡住、运行中途崩溃时最后的文本先于 `exited` 送达，以及文本、审批请求和崩溃按此顺序送达（`TestMidStreamExitReportsInOrder`））、写出 5000 个工具调用参数增量后停在审批上的会话不拖住其他会话，其参数能拼回原文且审批在全部参数之后（`TestStalledSessionDoesNotHoldAnother`）、唯一有序的事件路径（状态或扩展 UI 事件之前先刷新待合并的增量）、工具调用参数增量按 pi 的形状每个内容块合并为一个事件，带最后一个用量且从不出现 `"usage":null`（`TestCoalescerMergesToolcallDeltas`、`TestCoalescerToolcallUsageNeverNull`）、各会话共享背压（`TestCoalescerBackpressureIsShared`：emit 被挡住时，另一个会话的 `Push` 在满队列后阻塞，emit 恢复后所有事件按顺序到达），以及经 `Manager` 走完的会话生命周期：pi 从不回答 `get_state`；调用超时后迟到、带过期 id 的响应；忽略 stdin EOF 的卡死 pi 在关闭宽限期后被杀；调用等待中 pi 退出；畸形记录和响应；超长记录；退出后和关闭后重新打开同一会话文件；中止启动（取消、`Close`、`CloseByFile`、关闭应用）；取消等待中的调用；写入途中取消调用不会杀掉 pi（`TestCancelMidWriteKeepsPiRunning`：pi 按序收到完整的帧，过了被取消帧的期限仍在运行）；流式输出中中止和关闭；页面重新加载（`TestCloseAllOnReload`：`CloseAll` 停止一个流式会话和一个已保存会话，`RunningCount` 立即降为 0；旧写入进程的 stdin 关闭被挡住时，立即重新打开该已保存文件既不登记也不启动第二个写入者，放行后新进程能响应 `get_state`；仍可启动新会话；被关闭的会话不报告 `exited`）；以及各阶段会话并存时关闭应用。每个生命周期测试最后都检查：进程已回收、两个读取协程已返回、退出回调已执行、没有写协程仍占着写入槽。
- `main`（`pageloads_test.go`、`quitguard_test.go`）：首次页面加载不停止任何会话，之后每次加载都调用 `CloseAll`；`quitGuard.reveal` 只在没有跟踪的窗口时打开窗口；跟踪的窗口尚未显示时等待（启动期间交接的第二个实例先执行，然后是启动本身）；否则显示最早的窗口。mygo 调用本身（`RequestSingleInstanceLock`、`OnSecondInstance`、`OnActivate`、`Page.OnDidNavigate`）以及导航提交与页面调用之间的顺序需要桌面窗口，靠手动检查（手动 QA）。
- `main`（`menu_test.go`）：darwin、Linux 和 Windows 上英文和中文菜单栏的结构、角色、快捷键和命令相同；brandy 的每个标签都经 `menuZh` 翻译，表中没有未使用的条目；「帮助」在 macOS 上是 `RoleHelp`，其他平台是普通标签；快捷键与固定列表一致；同一命令的中文与 `frontend/src/lib/i18n.ts` 的 `zh` 对象一致（每个页面键恰好出现一次）。

启动进程的 Go 测试分三类，互不混用：

- 交叉编译：CI 的 `cross-build` 任务以 `CGO_ENABLED=0` 构建六个目标，不运行任何东西。
- 夹具执行：测试二进制自身充当 pi 或登录 shell 的 Go 测试。在 Linux（门禁和 CI）和 macOS（CI）上以 `-race` 运行。Windows 的 CI 以 `-race` 运行整个模块（见 [Windows 上的跳过](#windows-上的跳过)）。
- 真实 pi：下文的集成测试，需要 `BRANDY_AGENT_INTEGRATION=1`。CI 在 `frontend` 任务中通过 `scripts/test-real-pi.sh` 运行它们。

`agent` 和 `app` 测试共用一个假 pi：`internal/pitest`（只有测试导入它）。`TestMain` 中的 `pitest.RunChild` 让测试二进制重新运行时充当 pi，`BRANDY_AGENT_TEST_PI_SCRIPT` 中的 JSON 脚本按会话、启动顺序或可执行文件路径规定回答、要输出的记录、要写的 stderr、要记录的内容、`--version` 输出的版本，以及何时退出。`app` 中每个假安装都有各自的路径（Windows 上为 `pi.exe`）、版本和 RPC 启动记录。`pitest.RunChild` 按调用路径（`argv[0]`）查找该路径专用的程序。没有 Go 测试使用 shell 脚本充当 pi，所以这两个包在 Windows 上也能构建和运行。子进程继承 `GORACE=halt_on_error=1`，其中的竞态会让它以退出码 66 退出。

只有 `app` 的假安装、`piinfo` 的 Bun 路径夹具和 `gittest.OnPathWithCompletion` 使用 `pitest.InstallReadOnly`。在 Darwin 上，它在该测试私有的 `t.TempDir` 中为正在运行的测试二进制建立硬链接，不必为每条路径写入一份可执行文件。测试不得修改硬链接指向的可执行文件或其元数据；清理时只删除链接。只有 `EXDEV`（跨设备）和 `ENOTSUP`（不支持硬链接）才改用独立副本。目标已存在、路径缺失、权限不足或其他意外错误都会使夹具准备失败。其他平台仍沿用原有的独立副本。pi 夹具仍启动真实的 `--version` 子进程；涉及 RPC 的测试也仍启动真实的 RPC 子进程。生产代码的发现逻辑和期限不变。

`TestSwitchingPiRefusesWithoutFallback` 仅为 `good` 和 `old` 可执行文件启用 `--version` 标记。测试失败时，这项诊断只报告清理前观察到了哪些临时空文件。入口标记表明子进程已解码脚本；写入标记表明子进程向 stdout 写入成功。两种标记都不能证明子进程正常退出，也不能证明父进程已收到或解析版本。标记的写入和检查都不保证成功：缺少标记不能证明子进程未启动或未到达对应位置。标记也不能确定超时原因。

`shellpath`、`auth`、`piinfo`、`agent` 和 `app` 进程测试重新运行各自的 Go 测试二进制，模拟登录 shell 或 pi。这些用例仍启动真实子进程，不依赖宿主的登录脚本或 pi 安装。在 macOS 和 Linux 上，模型列表、版本和登录 shell 探测的夹具把实际的 stdout 描述符交给独立进程。在 Windows 上，假 pi 自己启动这个进程，它继承 pi 的输出句柄，两者都通过回环监听向测试报告；登录 shell 探测在那里不做任何事。测试在释放并回收该进程之前核对探测结果。PTY 测试等待输出和退出事件，也验证子进程等待输入时能被清理。在 Windows 上还会通过目录名含空格的 `pi.cmd` 包装运行；进程树测试检查代替浏览器的 GUI 进程（标记为 GUI 子系统的测试二进制副本）在正常退出、取消和关闭应用后都还在。没有控制台的控制台辅助进程在正常退出后仍在。取消或关闭应用报告退出时，登录的所有控制台进程都已结束：忽略关闭事件的控制台子进程和登录进程、没有控制台的控制台辅助进程，以及以挂起状态创建、直到夹具收到关闭事件才恢复的迟到子进程。迟到子进程可能运行，也可能启动失败，测试记录是哪一种。另一个测试让映像检查失败，要求清理连 GUI 替身也结束（P-090）。

Git 测试需要本机安装 `git`。没有 Git 时，测试会跳过。

夹具不假定宿主的目录布局。工作区到达 brandy 时已解析符号链接，所以 `trust`、`mcp`、`piconf` 的测试在 `TestMain` 中调用 `ostest.UseCanonicalTempDir`，此后 `t.TempDir` 返回规范路径（macOS 上不是 `/var`，Windows 上不是 `RUNNER~1` 这类 8.3 短名）。`ostest.SetHome` 设置 `HOME`，在 Windows 上还设置 `os.UserHomeDir` 读取的 `USERPROFILE`。`ostest.JSONPath` 给写入 JSON 夹具的路径加引号并转义，因为 Windows 路径含反斜杠。`agent` 中 pi 的工作目录来自 `workDir`，它在删除目录之前先停止管理器的会话：Windows 无法删除正在运行的进程的工作目录。`gitx` 集成测试使用 `isolatedGit`，Git for Windows 系统配置中的 `core.autocrlf` 就不会改写测试文件。

`internal/permtest` 在测试的剩余时间内收回访问权限：`DenyRead` 让文件不可读，`DenyWrite` 禁止在目录中新建条目。在 Unix 上它修改权限位，以 root 运行时跳过；在 Windows 上它在访问控制列表中为当前用户加一条拒绝项，对 CI 运行器这样的管理员同样生效，并在此期间关闭进程的备份特权（P-101）。两种情况下访问仍然可行时都让测试失败，并在清理时恢复原来的权限位或列表。`internal/gittest.OnPath` 为 `files` 和 `gitx` 的信任测试在 `PATH` 最前面放一个假 git：名为 `git` 的测试二进制副本（Windows 上为 `git.exe`，那里名为 `git` 的 shell 脚本永远不会被找到），它记录参数，然后失败或调用真实的 git。brandy 每条命令都在 `PATH` 上查找 git，所以假 git 能看到每次调用。只有 `files` 测试使用的 `OnPathWithCompletion` 采用上文的只读安装方式；普通的 `OnPath` 仍使用副本。带完成记录的夹具核对安装文件与正在运行的测试二进制是否为同一文件：在 Darwin 上通过硬链接能力对照确定预期，其余平台（包括 Windows）必须是不同文件。`TestGitFixtureWithCompletion` 通过 `PATH` 上不带路径的 `git` 启动进程，核对转发的输出、入口记录和完成记录，不断言耗时。托管 Darwin CI 的夹具测试不包含 `files`；本地 Darwin 完整门禁覆盖该包。

### Windows 上的跳过

CI 的 `windows-go` 任务在 Windows 上对整个模块运行 `go vet` 和 `go test -race`。`scripts/go-test-report.ts` 读取 `go test -json` 的输出，打印失败构建和测试的诊断，并把跳过的测试与 `scripts/go-skips-windows.txt` 双向比较：未登记的跳过让任务失败，已登记却运行了的测试也让任务失败。只有每个包都报告了结果才比较；构建失败、panic 或超时本身就会让任务失败。清单为每一项写明原因。类别如下：

- POSIX 权限位和 umask（Windows 使用 ACL）。
- 文件系统 FIFO 和 `/dev/zero`；这些测试在 Windows 不编译的构建标签文件中，列在单独一节，所列文件必须存在。
- 登录 shell 的 `PATH` 解析，在 Windows 上不做任何事。
- 目录的搜索权限位，Windows 没有。
- 真实 pi 测试（CI 只在 Linux 的 `frontend` 任务中通过 `scripts/test-real-pi.sh` 运行）和真实会话测试。

只有添加清单项并写明原因，才能让测试在 Windows 上跳过；测试能运行后删除清单项。

Git 信任和加固测试把 `HOME` 设为临时目录、`GIT_CONFIG_GLOBAL` 设为空设备并设置 `GIT_CONFIG_NOSYSTEM=1`，不并行运行，标记文件写在 `t.TempDir()` 下。带陷阱的夹具（`internal/gitx/fixture_test.go`）设置 `core.fsmonitor`、`diff=evil` textconv、`filter=evil` clean 过滤器，以及 `post-checkout`、`post-index-change` 和 `reference-transaction` 钩子，每项都会创建一个标记文件。每个加固测试先运行普通 git 并要求标记出现，证明夹具确实生效，再运行 brandy 的命令并要求标记不出现。Git 用 POSIX shell 运行钩子和配置的命令，在 Windows 上是 Git for Windows 自带的 `sh`，所以夹具在那里也运行；标记文件路径用正斜杠写入。`TestStagingSkipsFsmonitorAndHooks` 在带陷阱的仓库中运行每个暂存写入。`TestCommitSkipsHooksAndSigning` 另加 `pre-commit`、`prepare-commit-msg`、`commit-msg` 和 `post-commit` 钩子以及一个 `gpg.program` 脚本；普通的 `git commit` 会全部运行，brandy 的提交一个都不运行，并在 `commit.gpgSign` 为 true 时拒绝。`TestRunArgv` 还通过可替换的 `command` 函数记录每条命令的参数和环境，包括提交参数、固定的 `apply` 参数以及标准输入上的补丁。`TestPartialCloneSkipsLazyFetch` 准备一个无 blob 的部分克隆，其 `core.sshCommand` 会创建标记文件：普通的 `diff --numstat`、`diff` 和 `restore` 会通过按需获取运行它，brandy 的命令不会。`TestFindGitRepoMatchesGit` 在去除空白和 `.git` 文件大小上限有影响的布局上，把 `FindGitRepo` 与 `git rev-parse --absolute-git-dir` 的结果对比。`TestOnlyRunGoStartsGit` 解析模块中的非测试 Go 文件，在 `internal/gitx/run.go` 之外直接启动 git 时失败，包括以 git 路径或同一包中声明的字符串常量给出程序、`exec.Cmd{Path}` 字面量、点导入 `os/exec`，以及以直接调用以外的方式使用 `exec` 函数。它只检查源码，不解析其他包的常量。

## 真实 pi 测试

真实 pi 测试是 brandy 与 pi 的 RPC 协议和扩展 API 之间的契约。`bun run test:real-pi`（`scripts/test-real-pi.sh`）在两个固定的 pi 版本上运行它们：

- `scripts/pi-contract/min` 固定为 `piinfo.Min`，即支持的最低 pi。两者不一致时 `TestPinnedContractVersions`（`internal/piinfo`）失败，所以支持范围的下限始终是测过的版本。
- `scripts/pi-contract/latest` 固定为最新的已测 pi 1.x。

每个目录有自己的 `bun.lock`，不属于根 lockfile。脚本用 `bun install --frozen-lockfile --ignore-scripts` 安装，给 pi 临时的 `HOME` 和 `PI_CODING_AGENT_DIR`（不碰用户的 pi、设置和登录），设置 `BRANDY_AGENT_INTEGRATION=1`，把 `BRANDY_AGENT_PI` 指向安装出的 `cli.js`，运行 `go test -count=1 -v -run 'RealPi|RealCompanion' ./internal/agent`。`go test -list` 选出的每个测试都必须出现 `--- PASS`；出现 `--- SKIP`、列表为空或有测试未通过，脚本都失败。测试需要 Node 22.19 或更高版本，不需要密钥：模型调用发往本地假服务。在 CI 中一次运行约 28 秒。

测试保留 pi 固定的依赖版本，不使用 overrides，确保测试运行的 pi 与用户安装的一致。夹具依赖用于 Linux CI，不随 brandy 分发。已登记确认的安全公告列在 [`scripts/audit-allow.txt`](../scripts/audit-allow.txt)。`GHSA-w3gc-668g-rf8f` 适用于 Windows，只为 `scripts/pi-contract/min/bun.lock` 登记（pi 1.6.0 固定了 cross-spawn 7.0.6）。`GHSA-3924-r96c-gp9w` 只为 `scripts/pi-contract/latest/bun.lock` 登记，因为 pi 1.10.0 把 minimatch 精确固定为 11.0.9。`GHSA-rfgr-cjwv-66j6` 为两个夹具锁文件分别登记，因为 pi 1.6.0 和 1.10.0 都把 semver 精确固定为 7.8.5。这些限定锁文件的条目不适用于根锁文件中的发现。匹配规则见[安全扫描](development.zh.md#安全扫描)。[#145](https://github.com/xcongcc/brandy-agent/issues/145) 跟踪移除夹具条目。

静态守卫让对照表与代码保持一致。它们是普通 Go 测试，在门禁中运行：

- `rpcCommands`（`internal/agent/contract_test.go`）列出 Go 发送的每种 RPC 命令及发送它的真实 pi 测试。`TestRPCCommandsAreContractTested` 解析本包的非测试 Go 文件，以下情况失败：`map[string]any` 字面量的键或 `"type"` 值不是字符串字面量、用索引设置 `"type"`（`command["type"] = x`）、某个类型没有对应行、某行对应的命令代码已不再发送。`TestRPCCommandRowsNameContractTests` 在某行指向不存在的函数或脚本不运行的函数时失败。每个真实 pi 测试结束时，指向它的每一行都必须已发送，且每个命令都必须成功。唯一的例外以原文列在 `refusals` 中：`compact` 可以返回 `Nothing to compact (session too small)`。
- `bridgeEvents`（`internal/bridge/events_test.go`）把 bridge 用 `pi.on` 订阅的 14 个事件分别对应到证明 pi 会投递它的真实 pi 测试。`TestBridgeEventsMatchSource` 在以下情况失败：`bridge.ts` 中的事件没有对应行、某行 bridge 已不再使用、`pi.on` 的事件名不是字符串字面量。pi 对未知事件名不报错，所以事件改名只会表现为真实 pi 测试中缺少的效果。`TestBridgeEventRowsAreProved` 在以下情况失败：某行指向的测试不在 `internal/agent` 中、不由 `scripts/test-real-pi.sh` 运行，或从未以该事件名调用 `eventFired`。pi 对未知事件名不报错，所以证据是计数：`BRANDY_AGENT_TEST_EVENTS=1` 时（Go 只通过未导出的 `Manager.eventCounts` 钩子设置它），bridge 在状态 `brandy-agent:bridge-events` 中上报每个处理函数运行的次数，`watchBridgeEvents` / `eventFired`（`internal/agent/contract_test.go`）等待计数出现。`session_shutdown` 在 Go 停止读取 pi 输出之后才运行，所以 bridge 还把计数追加为 `brandy-agent:bridge-events` 会话条目，测试在 Close 后从会话文件读取（在 pi 1.6.0 和 1.6.1 上该条目会写入文件）。

启动并检查真实 pi：

```sh
BRANDY_AGENT_INTEGRATION=1 go test ./internal/agent -run TestStartAndInspectRealPi
```

这个测试在临时 pi 档案下启动真实 pi 进程，发送所有不需要模型运行的命令：状态、命令列表、统计、会话树、条目、模型、思考级别、设置思考级别、自动压缩和名称、清空队列、中止、中止重试。它不发送 prompt，不消耗模型调用。

`TestPermissionModeSurvivesRestartWithRealPi` 把内置 bridge 加载到一个已有用户消息的会话文件中，用 bridge 命令切换到完全权限，重启会话，再克隆和分叉；默认值为默认权限时，每一步都必须报告 `allow`。命令不需要模型调用。

`TestAutoTitleRealPi` 让临时 pi 档案指向本地假的 OpenAI 兼容服务（写入 `models.json` 和 `settings.json` 默认值），不消耗 token。新会话第一次回复后得到服务返回的标题，重启后保留且不再请求标题；第一条消息前已改名的会话不发送标题请求。每次 prompt 都必须返回 `started` 处置，流式输出能被合并器解码的文本增量，每个 `message_update` 都带顶层 `usage` 对象，以 `message_end.message` 结束消息，并以布尔值 `agent_settled.aborted` 结束运行。已改名的会话还会用 `set_model` 切换模型，检查原始 `get_state` 数据包含 `SessionState` 读取的每个字段，把会话导出为 HTML（必须包含 `<html`），并请求一次压缩。档案把 `compaction.keepRecentTokens` 设为 1，因此第三个会话有两轮简短对话时就有一轮可压缩：它带关注点的压缩必须成功，且关注点必须出现在 pi 发出的摘要请求中（`customInstructions`）。用 `BRANDY_AGENT_PI` 指定要测试的 pi。

`TestAutoApprovalRealPi` 使用同类假服务，它还会返回工具调用和 AI 判断的回答。在自动授权会话中，`ls /etc` 被标记、判断一次、不弹对话框直接执行，并为 `call_1` 留下一条 `brandy-agent-approval` 条目；`sudo ls` 以底线代码 `privilege` 询问且没有 AI 判断请求，选择拒绝后不记录放行。

`TestCompanionHiddenSectionsRealPi` 使用同一个假服务，并在工作目录放一份 `AGENTS.md`、在档案中放一份 `APPEND_SYSTEM.md`。它读取 pi 为伙伴对话发出的请求中的系统提示词：默认包含 pi 的全部段和 `brandy-agent-companion` 段；七个段全部屏蔽时只剩角色提示词本身和工作目录，第一次和第二次请求相同，且仍声明 `bash` 工具；屏蔽两个段时保留其余五个。

`TestContextOverflowRealPi` 使用一个假服务：带标记的请求，或标志打开期间的所有对话请求，都返回 pi 能识别的 OpenAI 风格上下文长度错误；摘要请求总是成功，`keepRecentTokens: 1` 让较早的轮次可以压缩。测试检查页面依赖的事件顺序：失败回答的 `message_end`、带 `context_edit`（`replacement: null`）的 `entry_appended`、reason 为 `overflow` 的 `compaction_start`，以及带结果和 `willRetry: true` 的 `compaction_end`；之后要么重试成功，要么再次失败，并以 pi 的 "Context overflow recovery failed after one compact-and-retry attempt." 消息结束。`sessions.Read` 读取文件时必须返回该编辑。

`TestDeleteMessagesRealPi` 使用一个假服务，在提示要求时以 `read` 工具调用作答。删除一个带工具调用的轮次后，下一次请求中不再有该用户消息、调用及其结果，也没有不成对的调用或结果；该轮结束时 pi 为每个条目写入 `context_edit`，撤销被拒绝。调用 id 跨轮次重复（`call_0`）时，删除第一条回复只带走它自己的结果：后面一轮在之后的请求中保留真实结果，也不会被编辑。删除一条回复并在下一次运行前撤销，它会重新发给模型。待生效的删除不会进入手动压缩和分支摘要的请求；在会话树中导航到删除之前的条目后，该消息会重新发给模型。`sessions.Read` 必须返回删除记录和编辑。

`TestPlanReviewRealPi` 使用一个有两个模型的假服务。在一次计划运行之后，它先用 `set_model` 请求一个 pi 没有的模型，必须以 pi 的 "Model not found" 失败且不批准任何内容；然后切换到第二个模型，并发送带审阅 JSON 的批准命令，JSON 中包含换行、引号、`</edited-plan>` 和中文。批准后的运行只发出一次聊天请求，必须使用第二个模型并带有修改后的计划和备注；会话中必须只有一条 execute 消息，其 `details` 含计划 id 和审阅内容，计划回复保持不变；重复批准不再追加任何内容。

`TestReviewRealPi` 使用假服务和临时 Git 仓库。有效结论在一次模型请求后记录 `done`，该请求的工具列表含结论工具和 `read`，不含 `edit` 和 `write`，系统提示词中有 "Review mode is active."。先调用 `write`、再三次发送无效结论的运行记录 `invalid` 及路径原因，不创建文件，最后一次请求说明这是最后一次尝试。每次审查之后，下一次请求重新声明正常的工具；通过 `Prompt` 发送的 `/brandy-agent-review` 提示会被拒绝。

`TestSlimContextRealPi` 使用一个 chat completions 假模型，它每次回复都带推理内容（`reasoning_content`，写明它回答的是哪条用户消息；调用工具的回复用单独的标记）并接受图片的假模型，并关闭 pi 的图片缩放。第一轮带一张图片，并读取一个约 2,000 个字符的文件；精简之前，下一次请求带着图片、输出和第一轮的推理。保留一轮精简后记录三个条目（用户消息、输出和最终回复）；调用工具的回复保留推理，因为 chat completions 服务可能要求它出现在那里。在下一次运行之前重启后，该次运行的请求改带输出和图片的占位文字，不再有第一轮最终回复的推理，但仍有其工具调用的推理，保留轮的推理还在，所有调用都已配对；运行结束时 pi 为每个被精简的条目持有一条带内容的 `context_edit`，其中不再有输出或图片。第二次重启后，pi 自己的投影仍保留精简。压缩之前的精简以占位文字出现在摘要请求中，`session_compact` 会到达 bridge。

`TestThresholdCompactionRealPi` 用 `PiConfig.SetCompactAt` 写入 50% 的压缩阈值，假模型的窗口为 10,000 个 token，`reserveTokens: 100`（pi 自己的上限在 99%），`keepRecentTokens: 50`，并检查 pi 的 `settings.json` 中 `fake/fake-model` 的 `reserveTokens` 为 5000。每条提示补足到约 100 个估算 token，运行提示中的标记决定假服务对这次运行第一条回复报告的用量。40% 的运行结束时不压缩。`read` 工具轮次报告 60% 的运行接着出现 reason 为 `threshold`、带结果的 `compaction_start` 和 `compaction_end`，然后是这次运行的最后回复和 `aborted: false` 的 `agent_settled`：pi 在运行的轮次之间压缩，不中止运行。

真实会话读取：

```sh
BRANDY_AGENT_SESSION_FILE=/path/to/session.jsonl go test ./internal/sessions -run TestReadRealSession -v
BRANDY_AGENT_WORKSPACE=/path/to/project go test ./internal/sessions -run TestListRealWorkspace -v
```

这些测试只读取文件，不修改会话。

## 手工 QA

在真实 pi 和真实项目中检查：

- 安装和首次启动。
- pi 路径检测和版本提示。
- 使用临时主目录检查前，先退出正在运行的 brandy：单实例锁按用户和应用区分，不按主目录区分，再次启动只会把正在运行的窗口切到前台。`bun run dev` 有自己的锁。
- 独立档案：使用临时主目录，在其他档案中放入合成设置、凭据和会话。确认应用使用默认设置，只创建新档案，诊断和 pi 配置报告新路径，旧文件不变。新会话只出现在 `~/.brandy-agent/sessions/`。
- 设置损坏（临时主目录）：截断 `~/.brandy-agent/settings.json` 后启动 brandy。常驻的「设置文件已损坏」提示给出 `settings.json.corrupt-<时间>`，其字节与损坏文件相同，「设置 → 诊断」列出该备份。再对文件执行 `chmod 000` 并重启：出现「无法读取设置」，尝试保存后文件不变；`chmod 600` 后下次保存成功。浏览器预览中，`?settings=damaged` 或 `?settings=unreadable`（加 `&lang=zh` 查看中文）用模拟数据显示同样的提示。
- 新会话、恢复、重命名、分叉、克隆、会话树。
- 单实例（打包应用，各操作系统）：brandy 已打开并最小化时，从启动器、开始菜单或可执行文件再次启动它（macOS 上对应用包执行 `open -n`）：不会出现第二个窗口或进程，已打开的窗口被恢复并获得焦点。快速连续启动两次：只有一个窗口。macOS 上把窗口最小化后点击 Dock 图标：窗口被恢复，不会再开一个。`bun run dev` 仍可与打包应用同时启动。
- 重新加载：在一个项目中打开两个会话，并在其中一个里开始较长的运行，然后「视图 → 重新载入」（Cmd/Ctrl+R）。关闭宽限期过后，进程列表中没有重新加载前的 pi，只有重新打开的会话在运行；重新加载后立即退出不会询问正在运行的会话。编辑前端代码触发的热模块替换不停止任何会话。
- 用真实提供商测试自动生成标题：中英文对话在两种界面语言下，侧边栏、顶栏和命令面板都显示与对话语言一致的简短标题；第一次回复进行中改名，改名优先；分叉保留来源标题；密钥错误时保持第一条消息且不弹提示；在「设置 → 会话」中关闭后，新对话保持第一条消息。
- 用真实提供商测试压缩阈值：把「设置 → 会话 → 上下文压缩时机」设为 50%，在上下文窗口较小的模型上（或把自定义模型在 `models.json` 中的 `contextWindow` 调小，但不要低于 80,000 个 token：选 50% 时更小的窗口沿用 pi 自己的上限，不计入数量）新开对话。设置下方显示应用到了几个模型，关闭再打开设置后仍然显示；登录另一个提供商、保存或删除提供商之后数量会变化，「重新应用」把同一比例再写一次。让它执行包含多次工具调用的任务，直到上下文按钮超过 50%：运行中途，输入框上方一行显示「上下文达到压缩阈值，pi 正在压缩」，之后运行继续、不会被中止，期间发送的消息由 pi 排队。在模型选择器中关闭「自动压缩」后不再压缩。
- 用真实服务商精简上下文：在一个有多轮、读过大文件或附过图片的对话中，从上下文面板打开「精简上下文…」；保留的轮数越多，数量越少，运行期间「精简」不可用。用默认值精简，检查「上下文已精简」一行，发送一条消息，确认模型不再引用旧文件内容、较早的回复带「上下文中已修改」，并且关闭再打开对话后精简仍然有效。
- 伙伴：在侧边栏创建伙伴，分别从侧边栏和会话顶栏编辑，检查展开和紧凑视图。点击伙伴只新建对话，不发送消息。设置头像，检查打开和关闭的会话行均显示头像。从项目历史恢复对话，再确认删除伙伴后对话仍在列表中，但不再显示头像，伙伴文件移到废纸篓。在 `~/.brandy-agent/agent/agents` 和某个项目的 `.pi/agents` 中手写伙伴文件，让窗口重新获得焦点，确认文件出现（项目文件要在信任项目后才出现），损坏的文件连同原因列出。在 brandy 中编辑一个带注释和 CRLF 换行的文件，确认只有名称、简介和正文所在的行变化。用临时主目录放一个含伙伴的版本 7 `settings.json` 启动 brandy，确认每个伙伴一个文件，旧对话的头像和提示词照常可用；先把 `agent/agents` 设为只读可看到「重试」状态。浏览器预览中，`?companions=migration-failed` 和 `?companions=index-damaged` 用模拟数据显示这两种状态。
- 输入区：消息等待确认时再次尝试发送。确认只提交一次消息，草稿和附件保留至 pi 确认。
- 流式文本、思考块、代码块、Mermaid、数学公式和图片。
- 工具卡片：shell、read、edit、write、grep、find、ls、todo、子代理。
- 审批：允许一次、会话内允许、拒绝。
- 键盘和读屏软件（`bun run dev`，macOS 上用 VoiceOver；有条件时 Windows 上用 NVDA、Linux 上用 Orca）。只用键盘：
  - 空闲、焦点不在任何元素上：审批请求到达，播报「需要审批：允许 bash？」，焦点在请求上而不是选项上。单按 Enter 或空格不作回答；Tab 可到达选项。
  - 在输入框中输入时：审批请求到达，会播报，输入框保持焦点，按键不丢失。
  - 连续审批：回答一个后，焦点移到下一个排队的请求或输入框。不输入任何内容，等运行再次请求：焦点移到新请求。先在输入框中输入，焦点则留在输入框。
  - 交互坞中的 Esc：焦点移到输入框，请求保留，运行继续。
  - 计划卡片：「批准并开始」和「退出计划模式」把焦点移到输入框；「计划已就绪」只播报一次。「编辑计划…」打开「审阅计划」，焦点在计划输入框；Esc 把焦点还给「编辑计划…」；对话框中的「批准并开始」把焦点移到输入框。
  - 运行结束：当前对话中每次运行播报一次「回复已完成」；打开或切换对话不播报。
  - 从输入框按 ⌘K、⌘⇧M 和重命名：Esc 把焦点还给输入框。「从这里分叉」把焦点移到输入框。
  - 在有许多回复的对话中，运行期间和结束后按 ⌘[ 和 ⌘]（「会话」菜单快捷键）：从输入框按时视图移动，文字和光标不变，窗口不会后退导航；从消息列表按时焦点移到回复；读出回复序号；向上跳转后停止跟随，越过最后一条后按「下一条」重新跟随运行输出。在德语布局下重复一次：Windows 上 `Ctrl+ß` 和 `Ctrl+´` 触发菜单项（美式键码），`Ctrl+Ü` 由页面处理；macOS 上记录哪些按键能触发。
  - 覆盖式侧边栏（窄窗口）：打开时聚焦打开的对话；⌘B 或点击遮罩时焦点回到侧边栏按钮；选择对话后焦点移到输入框。右侧面板 sheet 及其选中的标签页同理。
  - 侧边栏树：屏幕阅读器读出名为「项目和对话」的树，每一项读出标题、层级、展开状态，打开的对话读作当前项。方向键、Home、End、Enter 和 Delete 按快捷键指南工作；按一次 Tab 离开树。
  - 右侧面板：标签读作标签并带选中状态；方向键移动，Enter 显示该标签，面板以标签名称朗读。
  - ⌘K：输入框读作组合框，每按一次方向键读出高亮的选项，停止输入片刻后读出结果数，按一次 Esc 关闭命令面板。
  - 会话记录：按标题导航（VO+⌘H、NVDA 的 H）在消息间移动，读出「你，<时间>」或「pi，<时间>」。Tab 到达「消息」区域，区域显示焦点环；方向键、Page Up、Page Down、Home 和 End 滚动它。「复制」读作「复制消息」或「复制回复」。工具卡片读出状态（失败的调用读作「失败」）和展开或收起，Enter 切换；没有可展开内容的卡片不是 Tab 停靠点。Tab 到某个「复制」按钮，用滚轮把列表滚走，再按 Tab：焦点从那条消息继续，而不是从页面顶部开始。
- 自动授权（真实提供方）：在权限按钮菜单（无需确认）和设置中选择自动授权。请求运行 `bun install` 这类符合请求的被标记命令：命令直接执行，卡片上有「已自动授权」标记，提示框显示理由和模型；重新加载会话后标记仍在。请求运行 `sudo ls`：对话框说明自动授权对提升权限始终询问，且没有发出模型请求。请求一个与对话无关的被标记命令（例如删除项目外的文件夹）：对话框显示 AI 判断的风险和理由。判断进行中停止运行：不弹出对话框。退出登录或使用错误的 API key：被标记的调用附「AI 判断不可用」询问。在英文和中文界面下检查对话框和标记。
- 权限模式：把会话切换到完全权限（需要确认，取消则保持默认权限），运行 `rm -rf build` 这类会被标记的命令，不弹出对话框；再开启计划模式，编辑仍被拦截。重启 brandy 并重新打开该会话，仍是完全权限。分叉和克隆该会话，都保持完全权限。在设置中修改默认值（选择完全权限需要确认）：新会话使用新的默认值，旧会话保持自己的模式。审批对话框打开时切换到完全权限：已打开的对话框仍决定那一次调用，下一次调用不再询问。取消勾选「使用 brandy 审批」后打开会话：按钮为划线盾牌，提示框显示「审批已关闭」，不能打开。以完全权限开启新对话：会话启动期间按钮显示完全权限。
- 计划模式：只读工具和修改拦截。使用真实提供商审阅计划：修改一个步骤、添加一条备注、选择另一个模型并批准；运行使用该模型并按修改后的步骤执行，会话记录显示备注和修改后的计划。
- 项目信任：拒绝、允许、重启会话。
- 更改面板：diff、复制 patch、还原、文件预览。打开还原确认后从菜单切换项目：确认框关闭，没有文件被还原，面板只显示新项目的行，且仍停在原来的标签。在超过 300 个文件的项目中，搜索一个「文件」列表未显示的文件并打开它。在 diff 对话框和文件预览中点击「显示」：系统文件管理器打开并选中该文件。
- pi 配置标签：显示当前默认值、提供商、技能、扩展、包、MCP 和 pi 文件路径。编辑直接写入 pi 的文件；已保存密钥保持隐藏。启动对话框仍会确认变化后的配置。
- 语音：在 `bun run dev:web` 中，「设置 → 语音」对任何带模型和音色的回环地址播放半秒提示音；基础 URL 含 `fail` 时显示密钥被拒绝，非回环地址未填密钥变量时要求填写，含 `novoices` 时点击「读取音色」后显示手动输入提示。在 `bun run dev` 中，把「其他地址」指向 `/var/tmp` 下的本地服务器，分别以流式 `audio/pcm` 和 MP3 文件提供 `/v1/audio/speech`（不要用真实密钥）：两种都试听，在慢应答期间停止并确认服务器看到请求结束，试听中修改字段，试听中关闭对话框，保存、重启，确认分区显示已保存的值且 `settings.json` 中没有密钥。`lib/speech-player.test.ts`、`lib/speech.test.ts` 和 `components/VoiceSettings.test.ts` 在模拟 IPC 边界的前提下覆盖播放器、数据块处理和设置分区。这些测试都不经过 bridge：试听必须在桌面窗口中实际听到（P-108）。
- 朗读：在 `bun run dev:web` 中，在「设置 → 语音」填好回环地址、模型和音色并勾选「朗读回复」。此后每条已完成的回复在「复制」旁有「朗读」，只有代码块的回复没有。基础 URL 含 `slow` 时等待一秒后播放六秒提示音：检查转圈、停止方块、等待中和播放中点击「停止朗读」、一条在读时朗读另一条，以及显示另一个会话时停止。基础 URL 含 `fail` 时弹出提示。在 `bun run dev` 中，针对 `/var/tmp` 下记录请求的本地服务器：朗读一条超过 500 字符的回复，确认请求只比播放提前一段；中途停止后再读一次（只请求缺失的分段）；更换音色后再读（请求全部分段）；切换会话再切回（请求全部分段）。`lib/speech-text.test.ts` 覆盖不朗读的内容（围栏、缩进、引用和列表里的代码；跨行的注释和 HTML 块；链接定义；裸地址）。`lib/speech-player.test.ts` 覆盖缓冲，包括在前面的音频即将结束时到达的分块，以及最后一块之后等待设备播完与停止时不等待的对照。在桌面窗口中，试听一段最后 200 毫秒换了音调的 PCM，确认能听到尾音。`lib/read-aloud.test.ts` 在模拟 IPC 边界的前提下覆盖分段、请求顺序和保留的音频。 基础 URL 含 `session` 时 mock 提供语音会话，这只能说明朗读仍然可用：长回复各段之间语调是否连贯，只能对着真实的 MOSS 服务听，并与同一条回复走无状态接口的效果对比。 自动朗读：朗读配置好之后输入区才显示开关；关着时发出的消息不朗读；打开时不朗读任何内容；下一条消息的回复在仍在输出时就能听到，无需点击；关闭即停止。在各平台的桌面窗口中要确认这条回复确实出声：它开始时没有自己的用户手势，浏览器比 webview 更容易放行。对着真实服务时，听句子之间的衔接，以及工具步骤之前的说明与随后的最终回复。
- 获取模型列表：在 `bun run dev:web` 中，基础 URL 含 `slow`、`fail`、`empty`，`anthropic-messages` API 以及不支持的 API 可以用模拟数据走到每种状态。在 `bun run dev` 中，把提供商指向 `/var/tmp` 下的本地模拟服务器，以两种格式提供 `/v1/models`（不要用真实密钥）：勾选、搜索、取消勾选 ID，在获取过程中修改基础 URL，编辑带已保存密钥的提供商并改主机，让部分模型声明 `context_length`、`max_completion_tokens`、`supported_parameters` 和 `modalities.input`/`supports_vision`、一个模型带无效值，使用「全部添加」，然后保存，检查 `models.json`（写入声明的值，包括 `input: ["text","image"]`，未声明的字段不出现），并确认默认模型未变。在模型行上开关「图片输入」并保存，用该模型开始新会话，确认图片不再被替换成 `(image omitted…)`；把输入框切换到纯文本模型，确认附件上方的提示。检查浅色和深色、中文以及纯键盘操作。
- 思考级别：在 `bun run dev:web` 中，Magpie 提供商的第一个模型带有映射：off 已隐藏、high 有自定义值、xhigh 已开启，并有采样参数；第二个模型的「推理」关闭。在 `bun run dev` 中，用 `/var/tmp` 下临时的 `PI_CODING_AGENT_DIR` 运行真实 pi：保存一个映射，确认 pi 的模型选择器提供的级别与摘要完全一致；打开提供商后不做修改直接保存，确认 `models.json` 未变；表单打开时手动修改 `models.json` 中的该提供商，确认保存被拒绝。检查浅色和深色、中文以及纯键盘操作。
- 对话：行内删除单个对话，多选批量删除；两者都把文件移到废纸篓。
- MCP：添加、启用、删除、重载会话。
- 工作树：创建、打开、移除、脏工作树二次确认。
- 扩展对话框、状态和 widget。
- 界面语言：使用新档案（移走 `~/.brandy-agent/settings.json`），操作系统中第一个受支持的语言是中文时，启动画面和应用都显示中文，没有英文帧（录一段慢速屏幕录像）；英文或法文在前（且其后没有中文）时显示英文。重启后保持不变。在中文系统上选择 English 并重启：仍为英文；选择「跟随系统」：重新跟随系统。Linux：`LANGUAGE=zh_TW:zh LANG=zh_TW.UTF-8` 显示中文，`LANG=C` 显示英文。Windows 显示语言为中文(繁體)、macOS 首选繁体中文时显示简体中文。选择「跟随系统」后更改操作系统语言（中文改为英文，再改回），启动一次，检查页面和更新器跟随新语言；在 macOS 上，这第一次启动时右键菜单、拼写检查和文件对话框可能仍是旧语言；再启动第二次，检查全部为新语言。检查更新：更新器窗口使用应用的语言。在中文下检查各系统上输入框的右键菜单和拼写检查。
- 菜单栏语言（`bun run dev`，各系统，两种语言）：终端不再输出 `mygo: the app is written in zh-Hans, but MyGo's own strings are in English there…`。应用打开时在设置中切换 English ↔ 中文：不重启，所有菜单标题和菜单项都会变化（文件、视图、会话、帮助，以及编辑、窗口、退出、重新载入、缩放、全屏等角色项，和 Check for Updates… / 检查更新…），并且新对话、命令面板、显示/隐藏更改面板、导出为 HTML…、pi 文档仍可从菜单使用。切换后 Cmd/Ctrl+K、+B、+Shift+G、+F、+N、+W 仍然有效，两种语言下菜单显示相同的快捷键。`go tool mygo dev -lang zh-Hans` 不改设置即可显示中文菜单（页面可能仍按保存的设置显示）。
  - macOS：应用菜单为 brandy / 关于brandy / 隐藏brandy / 退出brandy；「帮助」在两种语言下都有搜索框；实时切换后「窗口」菜单仍列出打开的窗口。以中文重启后，「编辑」显示 开始听写… / 表情与符号，「服务」子菜单为中文，输入框的 WebKit 右键菜单为中文。如果包内已有这些键（`plutil -p <app>/Contents/Info.plist | grep -A3 CFBundleLocalizations`）它们仍为英文，请报告：此时包需要 `zh-Hans.lproj`。`bun run dev` 使用带 `.dev` 的包标识和独立的偏好；也要检查打包后的 `go tool mygo build`。
  - Windows：按 Alt 或 F10 打开菜单弹窗（标题栏已隐藏）。标签为中文，「文件」末项为 退出，深色和浅色主题正常显示，「打开项目…」的文件夹对话框按钮为中文。
  - Linux：Alt 或 F10 显示自动隐藏的菜单栏，标签为中文。在「跟随系统」下，`LANGUAGE=zh_TW:zh LANG=zh_TW.UTF-8` 显示中文菜单，`LANG=C` 显示英文菜单。
- 设置：主题模式、四套色板、语言、字号、发送键、通知。「外观」和「通知」是独立分区；不再有单独的「提供商」页。
- 侧边栏树：展开和收起项目，检查单行会话列表，搜索项目名和对话标题，从「项目」标题批量选择对话。
- 提供商登录：提供商列表从 pi 加载，可搜索；默认保持 anthropic，选择后才切换。
- 设置下拉框：提供商和模型字段展开时选中当前标签，输入即过滤，支持键盘选择；有条目时没有空白区域。自定义提供商的 API 字段（pi 配置 → 添加或编辑提供商）已有值时用展开按钮或下方向键仍显示全部九个 API 名称，输入即过滤，保留自定义值，第一次 Escape 关闭列表、第二次关闭对话框，确认中文输入法候选词的 Enter 不提交。
- 技能：搜索过滤列表，skills.sh 可打开，「添加技能路径」在列表上方。扩展路径和包的表单位于各自列表上方。MCP 服务器提供 pi 文档链接。
- 上下文徽标：百分比使用 10 px 文字，悬停时改变表面、边框和文字颜色。
- 刷新期间刷新图标旋转。纯图标按钮显示提示。
- 退出保护：有运行中的会话时，关闭最后一个窗口和「退出」菜单（Cmd+Q）都只提示一次。「取消」保留窗口、界面状态和运行；「退出并停止」停止 pi。
- 更新检查和 Gatekeeper 流程。

平台检查：

- macOS arm64 是主要验证平台。
- Windows 和 Linux 构建需要在实际机器上补做运行时检查。Windows 应用内登录：通过真实 `pi.cmd` 完成账户登录和 `--api-key` 登录；取消后任务管理器中不残留 `node`/`cmd` 进程；账户登录打开的浏览器在完成和取消后都保持打开；模型列表刷新；cmd 和 PowerShell 中的终端登录方法仍可用。记录测试的 Windows 版本号。

## 浏览器检查

只修改前端时，使用浏览器模式：

```sh
bun run dev:web
```

查询参数可以改变 mock：`?platform=windows` 或 `?platform=linux` 预览对应平台的构建（默认 macOS；`windows` 时项目列表另有盘符路径、UNC 路径和盘符根，用于检查项目名），`?ui=N` 以界面字号 N（11 到 22）启动，`?lang=zh` 显示中文界面。

重点检查：

1. 设置面板的文字与输入区域。
2. 代码字号影响 Markdown 代码块、diff、工具输出和预览。
3. 界面缩放后，对话框仍在窗口内。
4. 关闭「按 Enter 发送」后，Enter 换行，`⌘Enter` 发送（`?platform=windows` 时为 `Ctrl+Enter`）。输入框提示、扩展输入坞、设置、顶栏和命令面板在 Windows 和 Linux 上显示 `Ctrl`，在 macOS 上显示 `⌘`。
5. 每套色板的暗色和亮色模式。
6. 正文和标签保持 4.5:1 对比度下限。用 Tab 键依次遍历侧栏、顶栏、对话记录的操作、一条「思考」行、扩展状态栏（每条状态的工具提示显示来源和完整内容）、输入框区域（包括上下文按钮）、右侧面板顶栏，以及一个包含按钮、复选框、文本框、下拉选择、组合框和自动补全输入框的对话框（设置、pi 配置）。每个获得焦点的控件，包括工具提示和弹出框的触发按钮，都显示完整、不被裁切的 2 px 实线焦点框；「复制」「从这里分叉」和「还原」在获得焦点时显示出来。有通知时按 F6 再按 Tab，通知显示同样的焦点框。在每套色板的浅色和深色模式下检查焦点框。用鼠标点击按钮不显示焦点框；点击文本框显示焦点框和品牌色边框。
7. App 根元素宽度（窗口宽度 × 14 / 界面字号）900 px 及以下时，侧栏带遮罩浮层显示，选择后自动关闭；1100 px 及以下时，右侧面板变为 sheet，但根元素宽于 900 px 且用户已关闭侧边栏时除外。在更改、计划、子代理三个计数都显示时（分别用一位数 6、2/5、3 和两位数 12、10/15、12 各测一次），右侧面板顶栏不出现横向滚动，刷新和关闭按钮完整可见：英文默认 360 px、380 px 的 sheet，以及最窄 280 px（在宽于 1100 px 的窗口中，在「调整右侧面板宽度」手柄上按 Home）。只有完整标签行放不下时，其他标签才收起名称；中文界面只显示更改计数时，360 px 下所有名称都显示。在 280 px 下限且计数为两位数时，当前标签的名称可能缩到完全不显示；此时只检查没有溢出、刷新和关闭按钮可以点到。用 Tab 键遍历顶栏，确认每个焦点框完整可见。
8. 中文界面没有明显的英文残留。
   「设置 → 会话」在两种语言下都显示「自动生成会话标题」开关；开启时，新对话的第一次模拟回复后，标题从第一条消息换成固定标题。「上下文压缩时机」下拉框提供「仅在快满时」和 50% 到 90%。
9. 顶栏宽度，在 Chrome 和 WebKit（Playwright）中各测一次：侧边栏展开时的 960、1000、1280 px 窗口，以及 344 px 窗口，每种都在界面字号 11、12、14、16、22 下，中英文各一次，分别使用每个状态标签（就绪、运行中、需要输入、休眠、错误），并有当前伙伴；另用 `?platform=windows` 测一次更宽的 `Ctrl+K` 提示。记录顶栏的 `clientWidth` 和收起级别（`data-topbar-stage`）。直到 344 px 设计下限，没有内容超出顶栏，「命令」和右侧面板按钮的中心点可以命中，清空标题后右侧按钮组至少留出 16 px。在 WebKit 中，把 `getBoundingClientRect` 的坐标乘以缩放比例后再传给 `elementFromPoint`（P-076）。
10. 按界面字号检查布局，在 Chrome 和 WebKit（Playwright）中各测一次，使用 `?ui=N`：960 px 窗口在字号 11、14、16、22 下，1280 px 窗口在字号 18、22 下，各在加载后和打开右侧面板后记录；字号 14 下的 900、901、1100、1101 px 窗口；以及字号 14 下的 344 px 窗口。记录根元素的 `clientWidth` 和 `data-layout-stage`、会话记录 `<section>` 的宽度、顶栏和输入框的级别、每个面板是静态停靠还是带遮罩的浮层，以及是否横向溢出。预期：宽于 1100 px 为级别 0，宽于 900 px 为级别 1（用户已关闭侧边栏时为级别 0），其余为级别 2；只停靠侧边栏时会话记录宽于 620 px，两个面板都停靠时宽于 460 px；没有溢出。960 px 窗口、`?ui=22` 启动时侧边栏隐藏且没有遮罩；打开后覆盖会话记录，选择对话后关闭。将根元素宽度固定在 1000 px，打开右侧面板，关闭再打开侧边栏：右侧面板保持打开，级别 0 时停靠且无遮罩，级别 1 时恢复带遮罩的 sheet。再次关闭侧边栏，关闭再打开右侧面板，确认其停靠。保持右侧面板打开，将宽度调整至 900 px（sheet），再调整至 901 px（停靠）；用户关闭的侧边栏保持关闭。打开侧边栏后重复缩窄操作：加宽至 901 px 时，自动隐藏的侧边栏恢复，右侧面板恢复为 sheet。在原生窗口中重复这些检查。不调整窗口、只在设置中修改界面字号，级别会随之变化。输入框在完全权限时窄于 784 px、默认权限时窄于 711 px 隐藏发送提示，两个边界各在 ±1 px 处检查。默认权限和自动授权按钮在任何宽度下都只显示盾牌，提示框和 `aria-label` 为模式名称。窄于 580 px 时隐藏思考级别，「计划」按钮和完全权限按钮只显示图标；验证此时仍能进入和退出计划模式，并能在默认权限、自动授权和完全权限之间切换。打开两个面板后缩至级别 2，只显示右侧浮层；加宽后恢复两个已打开的面板。再分别通过调整窗口和在设置中修改界面字号缩至级别 2，分别点击浮层以外区域和按 `Ctrl+Shift+G` 关闭右侧浮层：侧边栏保持隐藏且没有遮罩；打开后显示，加宽后停靠。面板宽度：在原生窗口中，分别在界面字号 11、14、22 下拖动每个面板的边缘，并用左右键、Home、End 和 Enter 移动它；边缘准确跟随指针（检查 WebKit 在界面缩放下的指针坐标），调整宽度时面板不会变成浮层，`aria-valuemax` 等于能保持当前布局的最大宽度，读屏软件读出分隔条名称和宽度，重启后两个宽度都保留。侧边栏为 440 px 时，缩窄窗口，根元素宽度到 1060 px 时侧边栏变为浮层。

11. 错误兜底界面：`?crash=<区域>`（仅开发预览）让该区域在渲染时抛错。区域有 `root`、`message`、`tool`、`markdown`、`settings`（打开设置）、`approval`（打开审批面板预览）和 `right-panel`；`message` 和 `tool` 只让第一项出错。检查每个兜底界面、同级内容照常渲染、「重试」（会解除探针）以及「复制详情」：复制的文本有「Recent interface errors」一节，含区域名，不含路径或 URL。再用 `?lang=zh` 检查一遍。生产构建中出现探针标记时，`scripts/check-crash-probe.sh`（由 `scripts/check.sh`、CI 的 frontend 任务以及 `scripts/release.sh web` 和 `build` 调用）会失败。
12. 工具输出高度，在 Chrome 和 WebKit（Playwright）中各测一次：分别用 `?ui=11`、`?ui=14`、`?ui=22`，以及一个较矮的窗口（约 600 px 高），展开一张长输出的工具卡（mock 中为 `bun add` 卡片）并点击「展开全部」。输出高度不超过会话记录滚动区 `clientHeight` 的 70%（且不低于 12rem），在卡片内滚动；除非 12rem 下限生效（Chrome 中 600 px 窗口、字号 22），卡片标题保持可见。展开状态下停靠和取消停靠右侧面板、在设置中修改界面字号，上限随会话区变化。窗口不变、运行持续输出时，滚动区上的 `--transcript-height` 不被重写。

浏览器模式使用 mock 数据，不能代替真实 pi 测试。

## 浏览器冒烟

`frontend/e2e/smoke.spec.ts` 用 Playwright 在系统安装的 Google Chrome 里操作 `dev:web` 的 mock 页面（`channel: "chrome"`；Playwright 不下载浏览器）。配置在 `frontend/e2e/playwright.config.ts`。

Markdown 冒烟测试检查代码块、Mermaid 图表和表格的紧凑操作栏：隐藏时不截获指针，显隐不改变正文尺寸，复制、下载和全屏操作可用。测试在窄窗口和较大界面字号下，通过专用预览会话夹具检查长代码、无语言标签的代码块和本地图片，还检查触摸设备和中文标签。断言依赖 Streamdown 当前的 DOM 结构，升级时需要复核。浏览器测试不代替原生窗口验证。

Markdown 冒烟测试也检查 Mermaid 全屏缩放、重置和返回行内图。WebKit 可能将上游全屏 SVG 的自动宽度解析为零（#204），即使 Chrome 渲染正常。修改全屏尺寸或升级 Streamdown 时，需要在原生窗口验证全屏。

会话历史测试会重命名一条已有会话，关闭后重新打开，回应审批，再删除会话。改动仅保留在当前预览页面，重新加载页面会还原夹具。`frontend/src/lib/api.mock-history.test.ts` 检查重命名或删除后的列表、搜索和按路径读取是否一致。测试还检查按叶节点读取时是否返回其固定夹具页中截至该节点的条目，叶节点为空时是否保留最新页，以及未知叶节点是否返回与 Go 一致的错误消息。测试还通过预览 API 操作聊天 store 的会话树导航：选定的叶节点决定刷新后的页面，会话树保留固定的线性历史，空夹具没有叶节点，未知叶节点不改变选定位置。选定位置仅属于当前打开的 mock 会话，关闭或替换会话时重置；不模拟分支摘要或新增树条目。两项测试均不写真实会话文件，也不调用桌面 IPC。

MCP 冒烟测试通过 **管理 MCP 服务器** 添加、禁用、重新启用和移除个人服务器，并检查重名处理。每次编辑后重新进入 **设置 → MCP 服务器** 核对摘要。关闭对话框不会丢失改动，重新加载页面会还原夹具。`frontend/src/lib/api.mock-mcp.test.ts` 检查摘要是否使用同一份列表、指纹是否随个人配置变化且不受工作区影响，以及写入被拒绝后列表是否保持不变。这两项测试均不覆盖桌面 IPC 或真实 MCP 服务器。

发送失败冒烟测试在预览页面中包装 `api.prompt`，只拒绝首次与指定草稿完全匹配的请求，测试结束后还原原方法。测试检查界面显示注入的错误、保留草稿，且会话记录未新增对应的用户消息。不编辑草稿直接重试后，草稿清空，会话记录中恰有一条对应的用户消息。测试还核对匹配的 API 调用恰有两次，无需等待模拟回复就能发现排队的重复请求。测试不涉及桌面 IPC 或 pi。

启动失败冒烟测试在新的预览页面上直接从空白输入框发送消息，不点击「新建对话」。测试在转发前拒绝首次 `api.startSession` 调用。界面显示错误并保留草稿，不新增用户消息。没有会话启动成功，也没有发送请求。重试时，测试用页面内的 Promise 暂挂启动调用，确认输入框不可用且没有发送请求。放行后，启动尝试恰有两次，只有一次成功。唯一的发送请求发生在启动成功后，使用启动返回的会话 ID 和原草稿。会话记录中恰有一条用户消息，输入框清空。即使断言失败，测试也会还原两个 API 方法并解除等待。测试不涉及桌面 IPC 或 pi。

上下文超限冒烟测试在对话中运行「Preview context overflow」。模拟数据按 pi 的事件顺序：失败的回答、它的 `context_edit`、超限压缩，以及再次失败的重试。测试检查压缩状态行及其原因、横幅中恢复失败的文案且没有「关闭」、页面重新读取文件后折叠的「失败的回答，已移出上下文」行，以及用键盘在横幅中按下「压缩上下文」后焦点移到输入框、播报压缩开始、横幅消失、上下文用量显示为未知。测试不涉及桌面 IPC 或 pi。

压缩阈值冒烟测试在「设置 → 会话 → 上下文压缩时机」中选择 80%，检查选择框以及状态「已应用到 3 个模型。」（数量来自模拟的 `piConfigSetCompactAt` 存进预览设置的覆盖值），然后关闭并检查状态消失。它不覆盖桌面 IPC、pi 的 `settings.json` 或 pi；这些由 `internal/piconf/compactat_test.go` 中的 `TestSetCompactAt…` 测试和 `TestThresholdCompactionRealPi` 覆盖。`TestSetCompactAt…` 测试由测试二进制自己冒充 `pi --list-models`（`BRANDY_AGENT_TEST_MODEL_LIST`，在 `TestMain` 中处理），所以在 Windows 上也运行。`frontend/src/app/models-changed.test.ts` 渲染 `AppDialogs`（所有对话框都换成桩），检查提供商保存或删除之后以及登录完成之后会重新写入已保存的阈值；桌面登录终端本身见下面的手工检查。

删除消息冒烟测试在预览中从页脚删除一条用户消息，检查确认框文案、折叠后的「5 messages deleted」行、展开的被删行没有「从这里分叉」和「删除」、焦点在输入框，以及「撤销」后消息重新出现。测试不涉及桌面 IPC 或 pi。

审查冒烟测试在「更改」面板中打开「审查…」，检查焦点先落在「审查内容」上，对对话框运行 axe，确认以 `-` 开头的基准在对话框内被拒绝，然后发起分支审查，检查「已请求审查」行和带两条问题的结果区域，并对结果运行 axe。

回复跳转冒烟测试在预览对话中按 `Ctrl+[` 和 `Ctrl+]`：从输入框跳转时，第一条回复移到视图顶部，草稿和焦点不变，出现「滚动到最新」；越过最后一条回复后按钮消失，播报区读出每次结果；从消息列表按键或从命令面板跳转时焦点都移到回复；从命令面板执行「下一条回复」回到最新消息；在设置对话框之上从命令面板执行「上一条回复」不移动对话；从命令面板执行「在对话中查找…」聚焦查找框。测试不涉及原生菜单、桌面 IPC 或 pi。

```sh
bun run test:smoke
```

- 需要按常规方式安装的 Google Chrome。Playwright 提示 `npx playwright install chrome` 时不要照做，正常安装 Chrome 即可。
- 它自己在 5179 端口启动 Vite，结束后关闭。5173 上的 `dev:web` 不受影响；5179 被占用时直接失败（`strictPort`），不会去测别的服务。
- 页面从 `/?platform=linux&lang=en` 打开，所以快捷键用 `Ctrl`，界面从英文开始。定位器使用角色和英文原文。
- 任何控制台错误或未捕获的页面错误都会让测试失败；警告不会。
- 无障碍测试对起始页运行 axe，标签为 `wcag2a`、`wcag2aa`、`wcag21a`、`wcag21aa`、`wcag22a` 和 `wcag22aa`，要求没有违规。
- 失败时，`test-results/<测试>/` 里有 `trace.zip`（`bunx playwright show-trace <路径>`）和截图。CI 里的 `browser-smoke-results` artifact 保存同样的文件。

它使用 mock 数据：不能代替 `bun run dev`、真实 pi 测试或手工 WebKit 检查（打包应用运行在 WKWebView 或 WebKitGTK 里，不是 Chrome）。

不稳定测试的处理：本地和 CI 都不重试。PR 上的冒烟失败就是真实失败。如果是测试本身写错了（定位器、顺序），在这个 PR 或紧接着的 PR 里修好再合并其他改动；不要加重试、固定等待、`test.skip` 或 `test.fixme`。等待一律用基于页面自身状态的 web-first 断言，不用 sleep。修好的不稳定原因记到[常见陷阱](pitfalls.zh.md)。

## 记录验证结果

记录受测构建的版本、提交、操作系统、架构及命令。标明跳过的平台，以及检查使用的是真实 pi、测试夹具还是浏览器预览。不沿用其他构建的验证结果。

## 性能检查

性能预算见 ADR-013。记录受测构建的测量结果。

自动检查统计工作量（调用次数、条目读取次数、挂载行数、读取字节数），不计时。它们在常规的 Go 和 Vitest 测试中运行。CI 不对 ADR-013 预算计时：计时结果仍是交付机器上的手工记录。

修改以下路径时重新测量。表中列出守护各路径的工作量检查。

| 路径 | 自动工作量检查 |
| --- | --- |
| 会话首屏读取 | 之前有 5k、50k 和 20 万个条目时，第一页读取的字节相同（`internal/sessions` 中的 `TestFirstPageReadsSameBytesForAnyHistoryLength`）；随机会话的各页拼接起来就是整条活动分支（`TestPagesConcatenateToActiveBranch`）。取消的读取不再读取（`TestReadStopsAfterCancel`）。`ReadAt` 在读取元数据前缀或标题尾部时取消，不返回会话内容，不再读取，也不写入缓存；未取消的重试返回完整元数据（`TestReadAtCancelsMetadataScan`）。普通元数据读取错误仍返回历史页（`TestReadAtMetadataErrorIsBestEffort`）。更早的一页只应用一次，且只在游标仍一致时应用（`store/chat.test.ts`，「earlier pages」）；在前面插入一页时，视图顶部那一行保持原来的偏移，行高比估计高或低、回复正在流式输出、原第一行被折叠时也一样；停在最新输出处的读者仍停在那里；插入的一页不会自行触发下一页加载；挂载的行数有界（`components/SessionTranscript.test.ts`，「earlier pages」）。浏览器冒烟在会话中部加载更早的页，比较加载前后顶部那一行，开启和关闭减少动态效果各一次（「keeps the row at the top in place when earlier messages load mid-transcript」），检查跟随流式回复时大多是滑动而不是直接跳到底部（「glides to new lines of a streaming reply while following it」），并在减少动态效果下跟随流式回复直到结束，流式输出期间加载或不加载更早的一页（「follows a streamed reply to the end with reduced motion」）。`lib/transcript-viewport.test.ts` 覆盖列表变矮、偏移被限制、在滚动事件前又变高时仍保持跟随，以及读者向上滚动时停止跟随。条目只折叠一次（`lib/transcript-folder.test.ts`）。列表只挂载有界的行窗口（`components/SessionTranscript.test.ts`，「long transcript」）。首屏耗时手工测量。 |
| 会话列表扫描 | 前缀中的重命名记录以换行符结束之前，`List` 和 `ReadSummary` 返回的标题仍为原名称（`TestSummaryTitleRefreshesAfterPrefixAppend`）。前缀读取发生非 EOF 错误时，列表跳过该会话且不缓存部分摘要；即使文件大小和修改时间不变，下次列表读取仍能恢复完整标题（`TestListRetriesTransientSummaryRead`）。尾部字节加一个块；只解析包含标记的行；只为返回的行读取尾部（`TestTailScanParsesOnlyBlocksWithToken`、`TestListReadsTailsOnlyForKeptRows`）。查找伴侣时，解码一条转义后的标记，跳过 300 条仅含无关 Unicode 转义或字面量 `\u` 的工具结果（`TestListCompanionMarkerDecodeBudget`）。 |
| 命令面板搜索 | 每个会话的正文扫描最多读取 `maxSearchBytes + 1` 字节，每块最多 64 KiB。每次正文读取前检查请求 context；检测到取消后不再调用底层读取（`TestSearchStopsReadingAfterCancel`、`TestSearchWithCancelledContextOpensNoSession`）。测试还在解码前、解码后及最后一次正文读取后取消，验证 `Search` 返回 `context.Canceled` 而不返回结果。`TestSearchStopsListingAfterCancel` 在扫描第一个候选文件的前缀时取消请求，验证搜索不扫描第二个候选文件、不打开正文，并返回 `nil` 结果和 `context.Canceled`。`TestSearchStopsListingDuringTitleTail` 通过 `Search` 在第一次读取标题尾部时取消，验证没有后续读取。`TestSearchCancelsTitleTailReads` 在标题尾部读取前、读取反向扫描块时、查找候选行换行符时，以及完整读取候选行时取消请求。`TestSearchCanceledTitleUpgradeKeepsPrefix` 在最后一次读取检查后取消，验证原有前缀缓存不被替换，随后调用 `List` 仍能取得标题。原始字节预筛不在内部检查取消。20 个会话中只有原始字节包含查询的那个会被解码（`TestSearchDecodesOnlyCandidateSessions`），`TestSearchPrefilterNeverRejectsAMatch` 检查字节过滤保留解码能找到的每个匹配。新的查询或关闭面板会中止进行中的调用（`components/CommandPalette.test.ts`）。`TestSearchMatchesOnlyTitleOfTruncatedSession` 检查被截断的会话只按标题匹配。 |
| 流式文本更新 | 文本和思考增量在 2,000 轮上读取的已结束条目数与 50 轮相同（`store/chat.test.ts`）。折叠只读取事件影响的部分并保留其他行对象（`lib/transcript-folder.test.ts`）。只有变化的行重新渲染（`components/SessionTranscript.test.ts`，「transcript rows」）。顶栏、侧边栏、输入区和变更面板不随增量渲染（`app/App.streaming.test.ts`）。已结束的代码块不再重新高亮，Streamdown 的选项保持同一对象（`components/Markdown.test.ts`）。显示每帧最多推进一次（`lib/stream-reveal.test.ts`）。 |
| 长会话中的流式工具输出 | `tool_execution_start`/`update`/`end` 在 2,000 轮上读取的已结束条目数与 50 轮相同（`store/chat.test.ts`）。每个事件的条目和运行记录读取次数（`lib/transcript-folder.test.ts`）。 |
| 在对话中查找 | 每行文本只折叠一次（`lib/transcript-search.test.ts`，「findInTranscript cache」）。在 2,000 行上每次按键调用一次 `findInTranscript`（`components/SessionTranscript.test.ts`）。 |
| 长时间会话的内存和滚动 | 200 行和 2,000 行挂载的行数相同，最多为视口行数加两倍 overscan（`components/SessionTranscript.test.ts`，「long transcript」）；持有焦点的行至多多挂载一行（「transcript semantics」）。 |
| 切换已缓存的会话 | 无。切换时对目标会话的条目折叠一次。 |

手工测量时记录：

- 数据集大小。
- 机器和系统。
- 冷启动或热缓存。
- 测量命令。
- 结果。

已记录的测量：

- 会话列表标题扫描（ADR-013 对应行，#51），2026-12-01。
  - 数据：由基准生成的 64.0 MB 会话（4 MB 前缀内有一次早期重命名，之后是以本包 Go 源码构造的 8 KB 工具结果）。
  - 机器：Linux x86_64，Intel Xeon Platinum 8259CL，2 vCPU，共享开发主机，不是交付机器。
  - 缓存：页缓存已热。
  - 命令：`TMPDIR=<临时目录> go test ./internal/sessions -run '^$' -bench ScanFileLarge -benchtime 50x -count 5`。
  - 结果：尾部无重命名时 `scanFile` 用时 24.6–27.3 ms（中位数 26.3 ms）；尾部有重命名时 12.6–20.3 ms（中位数 14.2 ms）。#51 之前只读前缀的扫描在同一文件上用时 12.2–16.4 ms（中位数 13.7 ms）。去掉 `_info"` 块过滤后，尾部无重命名的扫描用时 59–71 ms。在 50 ms 预算之内。该主机上读取 4 MB 前缀和其余 60 MB 本身就约需 25 ms，扫描开销已接近读文件的开销。会话列表只为返回的行扫描尾部，缓存保留结果直到文件变化。交付机器尚未测量。
- 流式回复渲染（ADR-013「流式文本更新」一行，#140），2026-12-03。
  - 数据：合成的助手回复，流式送入真实的 `Markdown` 组件。固定步长：重复的小节，每节包含标题、段落、嵌套列表、5 行代码块、表格和引用，共 2k、1 万和 4 万字符，每 16 ms 更新一次。token 回放：一条 12,433 字符的回复，含 14 个代码块（TypeScript、Go、Bash、Python、JSON）、14 张表格、列表和引用，拆成 4,580 个 pi 风格的 token 增量（单词、数字、标点、连续空白），每 16 ms 发送一个，与 Go 合并器的节奏相同。
  - 机器：Linux x86_64，Intel Xeon Platinum 8259CL，2 vCPU，共享开发主机；通过 Playwright 驱动 Google Chrome，视口 1280×900，内容栏宽 760 px，使用应用的 `styles.css`。不是交付机器。
  - 缓存：热缓存（语法、字体、Mermaid 和 KaTeX 由一次预热运行加载）。
  - 命令：一个临时页面，用 `vite build` 构建（生产版 React），由 `vite preview` 提供；主线程任务时间取 CDP `Performance.getMetrics` 中 `TaskDuration` 在整个流式过程中的增量，除以更新次数。「修复前」内联传入 `shikiTheme={["github-light", "github-dark"]}`，「修复后」不传。该页面没有提交。
  - 结果，固定步长：1 万字符时每次更新 9.4 → 4.7 ms；4 万字符时 19.4 → 8.5 ms，流式输出在修复前用时 10.7 s，修复后 8.4 s，理想值 8.0 s。
  - 结果，token 回放（各 3 次）：每次更新 7.2–10.5 → 2.8–3.0 ms；主线程工作合计 33.0–48.3 → 13.0–13.5 s；流式输出在修复前用时 84.9–91.0 s，修复后 74.9–75.0 s，理想值 73.3 s。每次更新的紧急渲染（`useDeferredValue` 追上之前）在修复前中位数 2.3–2.7 ms（p95 4.1–8.7 ms），修复后 0.1 ms（p95 0.2 ms），因为 Streamdown 根组件的 memo 现在生效了。
  - 浏览器冒烟的 mock 回复（502 字符，84 次更新，理想值 2.0 s）在整个应用的生产构建中约 2.5 s，修复与否都一样；在开发服务器上是 5–7 s：开发服务器上的时间来自开发版 React 和会话记录外围的应用（#25），不是 Markdown。交付机器尚未测量，WebKit 也没有测量。
- 整个应用的流式流畅度（ADR-013「流式文本更新」一行，ADR-036，#301），2026-12-15。
  - 数据：合成回复，由重复的小节组成（标题、带粗体的段落、带行内代码和链接的嵌套列表、5 行 TypeScript 代码块、2 行表格和引用），截取为 1 万或 4 万字符，并按 pi 的方式切成 token（单词、数字、标点、空白串）。稳定：每 16 ms 4 个 token，即 Go 合并器的节奏。成块：每 300 ms 75 个 token，模拟会缓冲的提供商。
  - 机器：Linux x86_64，2 vCPU，共享开发主机，同时运行着其他任务（负载 4–7）；通过 Playwright 驱动无头 Google Chrome，视口 1280×900。这不是交付机器。
  - 缓存：热缓存（先流式输出一次 mock 预置回复）。
  - 命令：`main`（475ea5f）和本改动的生产构建，由 `vite preview` 提供，各加两行补丁：打开 mock API，并把 store 挂到 `window` 上；补丁和脚本都没有提交。mock 回复结束后，脚本把 `agent_start`、`message_start`、文本增量和 `message_end` 送入 `useChat.getState().applyEvent`，按挂钟时间发送，所以跟不上的页面会晚结束。脚本读取 CDP `Performance.getMetrics` 的增量（`TaskDuration`、`ScriptDuration`、`RecalcStyleDuration`、`LayoutDuration`），统计长动画帧，并每帧采样所显示回复文本的长度。改动前后交替运行；1 万字符取 4 次的中位数，4 万字符取 2 次。
  - 结果，稳定，1 万字符：流式输出在改动前用时 20.7 s，改动后 17.3 s，理想值 17.3 s；长动画帧 29 → 4.5；显示文本最长的停顿 0.32 s → 0.15 s（第 95 百分位 67 → 33 ms）；帧间隔第 95 百分位 42 → 17 ms；主线程任务 21.0 → 10.7 s，其中脚本 13.8 → 5.0 s，样式重算 3.9 → 0.7 s。
  - 结果，稳定，4 万字符：改动前 106.7 s，改动后 74–84 s，理想值 68.9 s（之前主机较空闲时的一组运行：112.5 s 和 69.0 s）；长动画帧 388 → 15；最长停顿 4.4 s 和 44 s → 0.4–0.6 s；帧间隔第 95 百分位 67 → 33 ms；主线程任务 108 → 76 s，脚本 66 → 35 s，样式重算 28 → 4.0 s，布局 1.8 → 7.0 s。
  - 结果，成块：1 万字符时显示文本变化 80 → 415 次，4 万字符时 264 → 1,004 次，两次变化之间的中位间隔 283–300 ms → 17 ms；长动画帧 14.5 → 8 和 185 → 7.5。1 万字符时主线程任务 7.5 → 11.0 s，有所增加，因为回复改为每帧绘制，而不是每块绘制一次；4 万字符时为 32.3 → 31.7 s。
  - 渲染次数，开发构建，2k 字符稳定流（216 批），用 React DevTools 钩子统计：App、顶栏、侧边栏、输入区和状态栏各 281 → 4 次；转录区 293 → 284 次。改动前，整个流式过程中显示文本只变化了 7 次（P-110）。
  - 样式重算，同一个生产构建，去掉与保留代码块工具栏的 `:has()` 规则，1 万字符稳定流，交替运行：7.6–10.8 s → 0.8–1.0 s（P-109）。
  - 分块解析，Node 22，Streamdown 2.8.1 的 `parseMarkdownIntoBlocks`：从头解析在 2k、1 万和 4 万字符时分别用 1.2、3.8 和 10.2 ms；追加更新（流式的情形）分别用 0.17、0.15 和 0.59 ms。Streamdown 已经缓存已完成的块，所以应用不再另加缓存。
  - 尚未在桌面 WebKit 窗口和交付机器上测量，也没有用真实提供商测量。
- 命令面板无匹配搜索（#22），2026-12-03。
  - 数据：一个工作区中 150 个约 1.8 MB 的会话（共 273.7 MB），合成的 pi v3 条目：每轮一条用户消息，1–6 步助手消息（思考、文本和一个带用量的 `toolCall`）加 0.5–6.5 KB 的工具结果（十分之一为 20–50 KB），最后一条回答；与 `JSON.stringify` 一样不做 HTML 转义。每个会话都在 2 MB 内容预算之内，因此每个都会被读取，这是最坏情况。
  - 机器：Linux x86_64，Intel Xeon Platinum 8259CL，2 vCPU，共享开发主机，`GOMAXPROCS=1`。不是交付机器。
  - 缓存：页缓存已热。第一次调用前清空摘要缓存，因此包含一次冷的 `List(150)`；之后是热调用。
  - 命令：`internal/sessions` 中的一次性测试，生成一次数据，然后以查询 `zqxj nomatch` 计时 `Search`，分别在改动前的 `main` 和改动上运行。该测试不提交。
  - 结果：改动前第一次调用 5.6–5.7 s，热调用 4.9–5.2 s；改动后第一次调用 1.28 s，热调用 0.60–0.66 s。第一次调用现在主要是冷的 `List`。改动前，每次防抖后的按键都会启动这样一次扫描，被取代的扫描会一直跑完；现在页面会中止它。
- 第一页历史（ADR-013 中的一行，ADR-031，#22），2026-12-03。
  - 数据：10、50 和 200 MB 的合成 pi v3 会话，生成方式同上面的搜索测量。三种形态：没有压缩也没有待办列表；末尾前 4 MB 处有一次带提示词快照的压缩、没有待办列表；同样的压缩之后再有一个待办列表。
  - 机器：Linux x86_64，Intel Xeon Platinum 8259CL，2 vCPU，共享开发主机，`GOMAXPROCS=1`。不是交付机器。
  - 缓存：页缓存已热（读取前先流式读一遍文件）。
  - 命令：`internal/sessions` 中的一次性测试，计时 `Read` 和负载的 `json.Marshal`，统计分配和进程的 `VmHWM`，分别在改动前的 `main` 和本次改动上运行；然后在 bun 中对负载做 `JSON.parse` 和 `foldEntries`（取 3 次中最好的一次）。
  - 改动前的结果（任何形态，10/50/200 MB）：`Read` 130/590–650/1,550 ms，编码 60/280/780 ms，分配 47/241/617 MB，RSS 峰值 73/380/945 MB，负载 10/50/129 MB（200 MB 的文件在 128 MB 处截断，显示的是开头），解析 20/100/267 ms，折叠 7/28/86 ms。
  - 改动后的结果，末尾附近有压缩和待办列表：`Read` 63/66/101 ms，编码 9–14 ms，分配 14 MB，RSS 峰值 18–19 MB，负载 2.0 MB，解析 4 ms，折叠 1.4 ms，各种大小都一样。
  - 改动后的结果，没有待办列表：待办查找走到根，约每 MB 4.3 ms；有压缩时 81/239/858 ms，没有压缩时 92/368/1,210 ms，RSS 峰值 18–22 MB；负载、解析和折叠同上。约 30 MB 以上时这种情况超过 150 ms 的预算。

- 冷摘要缓存下会话列表查找伴侣（#159），2026-12-03。
  - 数据：同一工作区中的 150 个合成会话。文件大小 p50 为 1.62 MiB，p90 为 5.97 MiB。各文件 4 MiB 前缀内合计约 298 MiB。夹具有 15 条伴侣标记，没有尾部重命名。带 ANSI 转义的工具结果占 1%（`sparseEscapes`）或 20%（`coloredToolOutput`）。
  - 机器：macOS arm64，Apple M5 Max，Go 1.27.4。每次清空 Go 摘要缓存，不清空 OS 页缓存。生成夹具和验证结果均不计时。
  - 命令：`go test -c -o <scratch>/candidate.test ./internal/sessions`。对照版用 `go test -overlay <scratch>/old-guard-overlay.json -c -o <scratch>/baseline.test ./internal/sessions` 编译。overlay 将 `internal/sessions/sessions.go` 的绝对路径映射到一个副本，只把预筛中的 `mayEscapeMarker(line)` 换成 `7a0a6ad` 上的 ``bytes.Contains(line, []byte(`\u`))``。两版使用同一个计数夹具。两版二进制均用 `-test.run '^$' -test.bench '^BenchmarkListCold150$' -test.benchtime=3x` 运行，共七对，交替运行顺序。
  - 结果：低转义负载每次耗时 261–268 → 251–267 ms（中位数 267 → 257），分配量 355 → 351 MB，完整标记解码 1,184 → 15 次。带彩色工具输出的负载每次耗时 322–348 → 256–264 ms（中位数 331 → 262），分配量 428 → 351 MB，完整标记解码 22,128 → 15 次。耗时仅覆盖后端 `List(150)`，不代表侧栏首屏。

- 冷摘要缓存下会话列表的前缀扫描分配，2026-12-06。
  - 基线：`72f6b09`。沿用上述 `BenchmarkListCold150` 合成夹具、机器、Go 版本和缓存条件。普通完整记录借用读取缓冲区，超过缓冲区的记录使用独立存储。
  - 命令：分别用 `go test -c -o <scratch>/<variant>.test ./internal/sessions` 编译基线和候选版本。两版均用 `-test.run '^$' -test.bench '^BenchmarkListCold150$' -test.benchtime=3x` 运行，共五对，交替运行顺序。配对耗时（ms/op，基线 → 候选版本）：

  | 配对 | sparseEscapes | coloredToolOutput |
  | --- | ---: | ---: |
  | 1 | 332.9 → 298.9 | 368.3 → 307.5 |
  | 2 | 367.7 → 303.4 | 357.4 → 311.0 |
  | 3 | 355.4 → 304.5 | 358.0 → 311.0 |
  | 4 | 372.5 → 307.0 | 375.2 → 307.9 |
  | 5 | 379.3 → 329.9 | 385.7 → 330.1 |

  - 耗时中位数分别为 367.7 → 304.5 ms（−17.2%）和 368.3 → 311.0 ms（−15.6%）。两种负载的每次分配量均从约 351 MB 降至 12.4 MB，分配次数从约 171,000 降至 4,100。标记解码仍为每次 15 次。
  - 两版在 150 个会话的夹具上均返回相同的预期摘要及顺序。`TestIndexScanOrdinaryRecordAllocations` 对 512 条短记录执行内存前缀扫描，测得每次分配 4 次，上限为 64 次；基线分配 517 次，测试失败。会话测试覆盖长记录、末尾缺少换行符、取消及前缀与尾部的边界。耗时仅覆盖后端 `List(150)`，不含模型、网络、IPC 或浏览器渲染；分配量不是峰值或驻留内存。

- 热缓存下文件搜索排序，2026-12-06。
  - 基线：`25cfe246`。`BenchmarkWarmFileSearch` 生成 1,000、10,000 和 50,000 条合成路径，并按固定随机顺序排列。`component` 匹配大部分路径，`RareWidget` 匹配约 1%，`zzz` 无匹配。覆盖输入框与文件标签的结果上限（9 和 50）。填充缓存不计时，每次迭代调用 `Service.Search` 并保留最近一次结果。
  - 机器：macOS arm64，Apple M5 Max，Go 1.27.4。用相同基准分别执行 `go test -c -o <scratch>/<variant>.test ./internal/files` 编译基线和候选版本。两版均用 `-test.run '^$' -test.bench '^BenchmarkWarmFileSearch$' -test.benchmem -test.benchtime=100ms` 运行，共五对，交替运行顺序。耗时（ms/op）按配对顺序列出，分配量和分配次数为中位数。

  | 路径数/查询/上限 | 五次采样（基线 → 有界排序） | 耗时中位数 ms/op | B/op | allocs/op |
  | --- | --- | ---: | ---: | ---: |
  | 1000/component/9 | 0.312/0.342/0.361/0.377/0.395 → 0.077/0.072/0.080/0.082/0.080 | 0.361 → 0.080 | 91,283 → 1,752 | 36 → 23 |
  | 1000/component/50 | 0.305/0.349/0.372/0.382/0.388 → 0.082/0.082/0.088/0.096/0.089 | 0.372 → 0.088 | 92,768 → 4,923 | 36 → 23 |
  | 1000/RareWidget/9 | 0.109/0.121/0.127/0.129/0.131 → 0.119/0.120/0.129/0.144/0.128 | 0.127 → 0.128 | 18,800 → 17,757 | 1,030 → 1,023 |
  | 1000/RareWidget/50 | 0.114/0.120/0.128/0.129/0.130 → 0.120/0.128/0.130/0.143/0.129 | 0.128 → 0.129 | 18,800 → 19,416 | 1,030 → 1,023 |
  | 1000/zzz/9 | 0.086/0.090/0.097/0.098/0.100 → 0.092/0.091/0.099/0.108/0.103 | 0.097 → 0.099 | 1,064 → 1,064 | 21 → 21 |
  | 1000/zzz/50 | 0.087/0.091/0.092/0.099/0.092 → 0.091/0.091/0.099/0.108/0.098 | 0.092 → 0.098 | 1,064 → 1,064 | 21 → 21 |
  | 10000/component/9 | 6.269/5.953/6.332/6.483/6.559 → 0.676/0.694/0.760/0.838/0.740 | 6.332 → 0.740 | 1,850,461 → 7,872 | 214 → 193 |
  | 10000/component/50 | 6.422/5.946/6.386/6.504/5.820 → 0.699/0.709/0.728/0.896/0.716 | 6.386 → 0.716 | 1,851,972 → 11,040 | 214 → 193 |
  | 10000/RareWidget/9 | 1.345/1.212/1.270/1.297/1.203 → 1.206/1.186/1.177/1.426/1.232 | 1.270 → 1.206 | 179,544 → 167,873 | 10,203 → 10,193 |
  | 10000/RareWidget/50 | 1.317/1.214/1.240/1.291/1.228 → 1.212/1.198/1.220/1.441/1.233 | 1.240 → 1.220 | 181,048 → 171,040 | 10,203 → 10,193 |
  | 10000/zzz/9 | 0.987/0.958/0.905/0.973/0.968 → 0.899/0.899/0.910/1.076/0.921 | 0.968 → 0.910 | 7,184 → 7,184 | 191 → 191 |
  | 10000/zzz/50 | 0.981/0.980/0.906/0.918/0.961 → 0.910/0.899/0.899/0.976/0.907 | 0.961 → 0.907 | 7,200 → 7,200 | 191 → 191 |
  | 50000/component/9 | 48.795/49.649/51.041/47.645/49.872 → 3.531/3.545/3.564/3.912/3.658 | 49.649 → 3.564 | 11,003,128 → 34,656 | 965 → 937 |
  | 50000/component/50 | 49.017/49.596/56.113/48.888/49.708 → 3.521/3.584/3.770/3.890/3.718 | 49.596 → 3.718 | 11,004,632 → 37,824 | 965 → 937 |
  | 50000/RareWidget/9 | 6.811/6.701/7.087/6.666/6.857 → 6.298/6.162/6.436/6.696/6.444 | 6.811 → 6.436 | 883,192 → 834,656 | 50,949 → 50,937 |
  | 50000/RareWidget/50 | 6.876/6.586/7.171/7.303/6.825 → 6.320/6.221/6.567/6.720/6.632 | 6.876 → 6.567 | 884,696 → 837,824 | 50,949 → 50,937 |
  | 50000/zzz/9 | 5.030/4.741/5.009/5.047/5.041 → 4.767/4.631/5.525/5.020/4.824 | 5.030 → 4.824 | 33,968 → 33,968 | 935 → 935 |
  | 50000/zzz/50 | 5.061/4.800/5.374/4.987/5.049 → 4.775/4.628/5.575/5.013/4.846 | 5.049 → 4.846 | 33,984 → 33,984 | 935 → 935 |

  - 有界排序不再为全部匹配项分配空间和排序。50,000 条路径的宽泛查询从约 50 ms 降至 3.6–3.7 ms；选择性查询和无匹配查询的耗时仍主要来自评分。1,000 条路径的宽泛查询节省不到 0.3 ms。耗时不含索引、IPC 和渲染，分配量不是峰值或驻留内存。
  - `TestSearchRankingEquivalence` 与全量排序比较完整结果及顺序，覆盖同分、重复路径、大小写、空白以及默认和无效上限。`TestSearchBoundedRankingAllocations` 搜索 10,000 条小写匹配路径，结果上限为 9 和 50。每次搜索的分配次数上限为 16，不依赖耗时。候选版本均分配 5 次；恢复基线搜索后分别分配 27 和 26 次，测试失败。

- 更早的历史分页（ADR-031，#215），2026-12-05。
  - 数据：`BenchmarkOrdinaryEarlier` 生成 650 轮（2,600 条消息），包含用户和助手文本、配对的工具调用和结果。`scale8` 将文本和结果负载重复八次，轮数不变。
  - 机器：macOS arm64，Apple M5 Max，Go 1.27.4。页缓存已热。生成夹具和获取初始游标不计时。计时范围为 `ReadEarlier`，包括打开文件、游标验证、分支遍历和构造分页结果。基准保留最近一次分页结果。
  - 命令：`go test ./internal/sessions -run '^$' -bench 'Benchmark(OrdinaryEarlier|Read1000Messages)$' -benchmem -count=5 -benchtime=300ms`。分别在 `50a6bcc` 和仅在收集额外元数据时解码待办列表的版本上运行同一基准。
  - 结果：中位数 scale1 为 6.78 → 5.69 ms/op，每次分配量 3.39 → 3.16 MB，分配次数 17,630 → 8,630；scale8 为 13.86 → 11.06 ms/op，7.26 → 7.14 MB，9,416 → 4,626 次。已有的 1,000 条消息首页对照为 4.63 → 4.63 ms/op。按运行顺序记录五次耗时（ms/op）：scale1 7.409/7.344/6.729/6.761/6.782 → 5.892/5.808/5.657/5.684/5.694；scale8 13.924/13.864/13.902/13.748/13.334 → 11.063/11.286/10.984/11.062/10.996；首页 4.133/4.355/4.714/4.630/4.904 → 4.257/4.632/4.598/4.813/4.938。
  - `TestOrdinaryPageDigest` 在两版上得到相同的首页及更早分页 JSON（包含游标，不含临时路径），SHA-256 为 `81f1ec174659eb1f2f885f804f87de28433e39cfb25dd8e18738f492eaa58b82`。相对分配次数回归测试测得更早分页的单次访问分配 7 次，首页访问 16 次；撤销条件后均为 16 次，测试失败。本测量仅覆盖后端分页，不代表 IPC 或浏览器渲染耗时；分配量不是峰值或驻留内存。

- 更早的历史分页共享消息解码（#230），2026-12-05。
  - 基线：`cba00747`。沿用上述 650 轮合成夹具、scale1/scale8、机器、Go 版本及计时范围。分页显示与工具依赖跟踪共享消息解码；不改变旧记录的显示规则。
  - 命令：分别编译两个版本（`go test -c -o <scratch>/<variant>.test ./internal/sessions`），运行 `-test.run '^$' -test.bench '^BenchmarkOrdinaryEarlier$' -test.benchmem -test.benchtime=500ms`。五对样本交替运行顺序。原始测量：

  |---|---|---|---:|---:|---:|
  | 1 | 1 | base | 4583247 | 3160474 | 8629 |
  | 1 | 1 | candidate | 4599575 | 3144871 | 7630 |
  | 1 | 2 | candidate | 4163797 | 3144640 | 7629 |
  | 1 | 2 | base | 5182060 | 3160605 | 8629 |
  | 1 | 3 | base | 5235841 | 3160749 | 8630 |
  | 1 | 3 | candidate | 4237873 | 3145171 | 7631 |
  | 1 | 4 | candidate | 4100841 | 3144874 | 7630 |
  | 1 | 4 | base | 5090106 | 3160741 | 8630 |
  | 1 | 5 | base | 5114295 | 3160576 | 8629 |
  | 1 | 5 | candidate | 4184053 | 3144854 | 7629 |
  | 8 | 1 | base | 9281167 | 7144483 | 4627 |
  | 8 | 1 | candidate | 8185974 | 7146662 | 4096 |
  | 8 | 2 | candidate | 8107477 | 7146680 | 4096 |
  | 8 | 2 | base | 9519941 | 7144831 | 4628 |
  | 8 | 3 | base | 10636769 | 7144759 | 4627 |
  | 8 | 3 | candidate | 7880016 | 7146186 | 4095 |
  | 8 | 4 | candidate | 7694643 | 7146384 | 4095 |
  | 8 | 4 | base | 10000045 | 7145026 | 4628 |
  | 8 | 5 | base | 9970759 | 7144566 | 4627 |
  | 8 | 5 | candidate | 8065800 | 7147031 | 4097 |

  - 中位数：scale1 为 5,114,295 → 4,184,053 ns/op（−18.2%），3,160,605 → 3,144,871 B/op，8,629 → 7,630 次分配；scale8 为 9,970,759 → 8,065,800 ns/op（−19.1%），7,144,759 → 7,146,662 B/op，4,627 → 4,096 次分配。分配量不是峰值或驻留内存。本测量不含 IPC、浏览器、模型或网络。
  - 两个规模的完整分页 JSON 和游标摘要均与基线一致。共享解码分配次数为 6，对照独立解码为 7；恢复基线实现后两者均为 7，测试失败。不设置耗时门槛。

## CI

`.github/workflows/ci.yml` 运行：

- Go 格式、模块整洁、构建、vet，以及 `-race` 下的测试。
- 六个目标的交叉编译（只构建）。
- 前端格式、lint、类型检查、bridge 测试、真实 pi 测试（`scripts/test-real-pi.sh`，Go 版本取自 `go.mod` 且不用 Go 缓存，Node 22.23.5）、Vitest、浏览器冒烟（先打印 `google-chrome --version`）、发布辅助脚本和工作流测试，以及发布的 web 步骤（`release.sh web`：构建、崩溃探针检查、许可声明），产物作为 `ci-web` 上传。浏览器冒烟使用 runner 镜像自带的 Google Chrome；`release.yml` 会调用 `ci.yml`，所以 runner 镜像上的 Chrome 坏了也会挡住发布。
- 文档站构建。
- Windows 和 Linux 安装包（`package / windows`、`package / linux`）：发布用的打包工作流 `.github/workflows/package.yml`，以一次性更新密钥签名。它在 Linux 上为 amd64 和 arm64 构建 NSIS 安装器、deb、rpm 和更新归档，校验更新清单，并逐个核对安装包载荷与更新归档、Debian 和 rpm 元数据。见[发布工作流](release.zh.md#发布工作流)。
- 这些安装包的安装检查（`install / windows (amd64)`、`install / windows (arm64)`、`install / deb (amd64)`、`install / deb (arm64)`、`install / rpm (amd64)`、`install / rpm (arm64)`）：`.github/workflows/install.yml` 在干净的 Windows runner 或 `ubuntu:24.04`、`fedora:45` 容器中安装每个安装包，检查已安装文件、版本资源、卸载条目、快捷方式、桌面条目和链接库，然后再移除。从不启动应用。见[发布工作流](release.zh.md#发布工作流)。
- 在 Windows 上以 `-race` 对整个模块运行 Go vet 和测试（`windows-go`），并做上述跳过检查。其中包括 `internal/auth`（ConPTY 往返、`pi.cmd` 包装、取消和关闭应用后的进程树）和 `internal/app`（用假 pi 检查 pi 解析）。
- 在 macOS 上以 `-race` 运行 `internal/auth`、`internal/shellpath`、`internal/piinfo`、`internal/agent`、`internal/app` 的 Go 测试，然后打包 macOS 应用。这些测试使用合成子进程（测试二进制自身充当登录 shell 或 pi），登录测试在 macOS runner 上执行 PTY 往返断言。只有真实 pi 集成测试会跳过，由 `frontend` 任务运行。

`.github/workflows/security.yml` 在修改依赖的 PR 上、在 `main` 上和每周运行 govulncheck（符号级，GOOS linux、darwin、windows）和 `bun audit`（根 lockfile 以及 `scripts/pi-contract` 中的两个）。失败即阻塞；登记确认的公告在 `scripts/audit-allow.txt`。见[依赖](development.zh.md#依赖)。

`.github/workflows/release.yml` 运行发布流程。它先对标签所在提交跑完整个 `ci.yml`（含竞态检测），通过前不构建任何产物，见[发布工作流](release.zh.md#发布工作流)。它不会自动发布 draft。

## 已知缺口

- Windows 和 Linux 没有完整的运行时 QA。CI 每次变更都构建、检查、安装并卸载它们的安装包，但从不启动应用。
- 打包后的 WKWebView 没有自动化界面测试。
- 更新安装路径需要手工验证。

发现缺口时，在 pull request 和发布检查清单中记录检查范围和结果。

## 相关文档

- [本地开发](./development.zh.md)
- [架构与数据流](./architecture.zh.md)
- [功能实现](./features.zh.md)
- [发布](./release.zh.md)
