# 架构与数据流

[English](architecture.md) | 简体中文

brandy 是 pi 的桌面外壳。它在独立的 `~/.brandy-agent/` 档案中运行 pi，不实现模型调用，也不另建凭据或会话存储。

```mermaid
flowchart LR
  UI[React UI] -->|typed IPC| SVC[Go services]
  SVC --> MGR[Agent manager]
  MGR --> P1[pi --mode rpc]
  MGR --> P2[pi --mode rpc]
  P1 -->|JSONL events| MGR
  P2 -->|JSONL events| MGR
  MGR -->|coalesced events| UI
  SVC --> FS[文件 / Git / MCP / 设置]
  SVC --> AUTH[pty / ConPTY 登录]
  UI -->|首屏| JSONL[pi session JSONL]
```

## 组件

| 目录 | 职责 |
|---|---|
| `main.go` | 窗口、IPC 绑定、退出保护 |
| `menu.go` | 原生菜单栏及其中英文标签 |
| `internal/agent` | pi 进程、RPC 命令、事件、增量合并 |
| `internal/app` | 项目、设置、会话服务、菜单事件 |
| `internal/auth` | `pi auth login` 的终端：macOS 和 Linux 用 pty，Windows 用 ConPTY；Windows 10 1809 之前不可用（`auth.Supported`） |
| `internal/bridge` | 内置 pi 扩展，提供会话树、计划模式、审批、伙伴提示词、自动生成的会话标题、删除消息、精简上下文和压缩阈值 |
| `internal/sessions` | 会话 JSONL 读取、摘要、搜索 |
| `internal/files` | 文件列表、搜索、只读预览；只在受信仓库中使用 git |
| `internal/gitx` | Git 状态、diff、还原、按代码块暂存、提交、工作树；唯一启动 git 的位置 |
| `internal/atomicfile` | 原子替换文件，以及与 pi 共用的 `<path>.lock` 锁 |
| `internal/mcp` | `mcp.json` 读取，写入经 `atomicfile` |
| `internal/profile` | 独立档案路径、旧设置复制和进程环境 |
| `internal/piconf` | pi 设置、提供商、技能、扩展和包的读取，写入经 `atomicfile` |
| `internal/trust` | 项目信任资源、资源指纹和 pi 信任记录读取 |
| `internal/companions` | 伙伴 agent 文件：格式、发现、UUID 索引、编辑和迁移 |
| `internal/workspace` | 应用、会话和信任共用的规范工作区路径；不运行 git 的仓库查找 |
| `internal/settings` | 应用设置和 schema 迁移 |
| `internal/piinfo` | pi 路径发现和版本检查 |
| `internal/shellpath` | 登录 shell 的 `PATH` |
| `frontend/src` | React UI、状态、IPC 包装 |

## 窗口和 IPC

mygo 提供系统 WebView、窗口、菜单、通知和 IPC。Go 服务用 `mygo.BindAs` 绑定：

| 名称 | 服务 |
|---|---|
| `Desktop` | 启动状态、项目、设置、诊断、通知 |
| `Agent` | 会话、模型、事件、扩展 UI |
| `Sessions` | 会话文件列表、读取、删除、导出 |
| `Files` | 文件搜索和预览 |
| `Git` | 状态、diff、还原、代码块、暂存和取消暂存、提交、工作树 |
| `MCP` | MCP 配置 |
| `Auth` | 登录终端（pty / ConPTY） |

`frontend/src/mygo.ts` 由 `bun run generate` 生成。它导出每个绑定方法的 TypeScript 签名。不得手改这个文件。

每个导出的 Go 方法都会出现在 IPC 表面。新增导出方法前确认它需要给页面调用。渲染进程被攻破时，页面可以调用所有导出方法。

进程配置和生命周期不绑定。`agent.SetBridgePath`、`agent.SetGuardGate`、`agent.Shutdown`、`agent.CloseAll`、`agent.RunningCount`、`agent.CloseByFile`、`agent.ExportHtml` 和 `auth.Shutdown` 是包级函数，内部调用未导出的方法，由 `main.go` 和应用服务调用。`internal/agent/surface_test.go` 和 `internal/auth/surface_test.go` 把绑定的 `Agent`、`Auth` 方法集与显式白名单比较，新增导出方法在审查前会让测试失败。`Agent.Start` 不接受信任标志或扩展路径：它总是加载内置 bridge，并根据保存的信任决定决定是否传 `--approve`。

威胁模型：渲染进程被攻破即等同于本地代码执行。合法 IPC 已能运行代码：`Agent.Start` 加一条提示词就能让 pi 运行 bash，`Desktop.SetPiPath` 会运行所选的可执行文件。因此收窄 IPC 表面不是为了隔离渲染进程，只有两个目标：移除没有产品用途的进程配置和生命周期能力；由后端而不是页面做信任决定。出于同样原因，逐个校验每个绑定方法的参数（例如拒绝任意工作区路径）不是目标。

## 进程模型

每个打开的会话对应一个 `pi --mode rpc` 子进程。

启动参数：

- 新会话：`--session-id <id>`，可选 `--name`、`--approve`、`-e <bridge>`。
- 恢复会话：`--session <path>`。
- 环境变量：`BRANDY_AGENT=1`、`BRANDY_AGENT_SESSION_ID`、`BRANDY_AGENT_GUARD`（`on` 或 `off`：内置审批开关）、`BRANDY_AGENT_PERMISSION_MODE`（`smart`、`auto` 或 `allow`：会话保存自己的模式之前使用的模式，即启动时设置中的默认值，新会话可由 `StartRequest.PermissionMode` 指定）、`BRANDY_AGENT_WORKSPACE`、伙伴相关变量（`BRANDY_AGENT_COMPANION_ID`、`BRANDY_AGENT_COMPANION_SESSION_ID`、`BRANDY_AGENT_COMPANIONS_INDEX`、`BRANDY_AGENT_PROJECT_AGENTS` 和 `BRANDY_AGENT_PROJECT_AGENT_HASHES`，见[伙伴](#伙伴)）、`BRANDY_AGENT_AUTO_TITLE`（`on` 或 `off`：启动时「自动生成会话标题」设置的值，其他取值按关闭处理）、`BRANDY_AGENT_COMPACT_AT`（启动时「上下文压缩时机」设置的值，占上下文窗口的 50 到 95%；`0` 或其他取值表示交给 pi 自己的上限，见[压缩阈值](features.zh.md#压缩阈值)）、`BRANDY_AGENT_GRANTS_FILE` 和 `BRANDY_AGENT_GRANTS_WORKSPACE`（brandy 的 `approvals.json` 和项目的信任键，项目未被明确信任时两者都为空；见[审批和计划模式](#审批和计划模式)），以及下文所述的档案路径。

`Agent manager` 用 map 保存会话 id 到进程。会话关闭时，Go 侧关闭 stdin，等待 3 秒，再杀进程。

档案中的会话只由一个应用实例持有：`main.go` 在接触档案之前取得 mygo 的单实例锁；第二次启动把命令行交给正在运行的实例（它显示自己的窗口）后退出。锁按应用标识区分，因此 `bun run dev` 构建与打包应用仍可同时运行，共用同一个 `~/.brandy-agent/`（ADR-039）。会话只有页面持有引用：页面每次在首次加载之后再加载时，主窗口调用 `agent.CloseAll`，立即把所有已登记的会话移出会话表，并像 Close 一样在后台关闭进程。manager 仍可启动新会话。

关闭应用时，manager 先永久禁止启动，再从会话表移除已登记的会话。设置这一状态与 `Start` 创建子进程并登记会话共用一把锁。如果关闭先取得这把锁，之后到达启动步骤的 `Start` 会返回 `the app is quitting`，不会创建子进程或登记会话。解析可执行文件和关闭进程仍在锁外进行。关闭应用时也等待此前已从会话表移除的进程完成有时限的关闭操作，包括尚无已知文件的会话。关闭操作返回并不保证进程已退出。

`app.PiResolver` 决定运行哪个 pi 可执行文件。新会话、恢复会话、应用内登录和模型列表都向它取，不各自查找 pi，也不回退到 `PATH`。它保存最近一次检查得到的兼容可执行文件，或 pi 未就绪的原因；启动失败时报告这个原因。首次检查完成前，启动会等待它，受调用方 context 和探测超时约束。每次检查（启动时发现、重新检查或设置新路径）都在同一把锁内递增代号并读取设置快照；只有代号仍是最新的结果才会生效，较慢的旧设置探测不会覆盖新设置。路径变化只影响新启动；已经运行的会话保留原进程。

pi 不锁定会话文件，启动时也会写入。在同一个 manager 内，恢复会话时先按绝对路径占用会话文件，再关闭原有的写入进程，包括尚未响应 `get_state` 的进程。确认这些进程退出后，才启动并登记新进程。登记后立即释放路径，无需等待 `get_state`，因此下一次恢复仍可关闭正在启动的进程。取消调用或关闭应用会中断恢复请求的等待。已从会话表移除的写入进程仍会被跟踪；未确认退出前，重试也不会启动新进程。

删除会话与恢复会话共用同一个路径占用机制。删除必须确认已知的写入进程退出，并持有路径直到同步废纸篓操作返回，无论成功还是失败。恢复请求取得路径后重新检查文件是否存在。取消调用或关闭应用会中断删除请求的等待，但不会中断已经开始的废纸篓操作。

不同路径的会话互不阻塞。每个进程有自己的上下文和工具状态。

```mermaid
sequenceDiagram
  participant UI as React UI
  participant M as Agent manager
  participant P as pi --mode rpc
  participant F as Session JSONL

  UI->>M: Start(cwd, path)
  M->>P: spawn
  M->>P: get_state
  P-->>M: state
  M-->>UI: ready
  UI->>F: read session JSONL
  F-->>UI: transcript
  P-->>M: events
  M-->>UI: coalesced events
  UI->>M: prompt
  M->>P: prompt
  P-->>M: response + events
  UI->>M: close
  M->>P: close stdin
```

## RPC 帧

pi 通过 stdout 输出 JSONL，每行一个 JSON 对象。类型：

- `response`：命令响应，按 `id` 匹配。
- `extension_ui_request`：扩展 UI 请求。
- 事件：`agent_start`、`message_update`、`tool_execution_start`、`agent_settled`。其他事件见 pi 文档。

会话的 `prompt` 始终携带排队策略。pi 根据自身状态决定启动还是排队；状态可能在前端收到 `agent_start` 前已改变。前端对每个会话只保留一个待确认提交，确认后才清除本次输入。确认不改变运行状态；`agent_settled` 结束运行。

Go 侧行为：

- `dispatch` 按 `id` 把响应交给等待的调用。
- UI 请求单独发给前端，不进入事件归约。
- 其他记录交给 manager 和 coalescer。
- 单行上限为 64 MB。超长行被丢弃，并产生一条错误事件。读取器边读边丢，不先缓存整行。
- stderr 保留最后 200 个非空行，用于崩溃信息。它不是日志系统。它使用同一个行读取器，单行上限 64 KiB；更长的行记为 `[diagnostic line too long]`，管道继续被读取。

命令调用有超时。期限覆盖等待写入槽、写入本身和等待响应三段。写入前期限已过的请求不会发出。同一时刻只写一帧；后来的帧排在当前帧之后，自身期限到时即停止等待。取消调用只让调用方停止等待，不会撤回已开始写入的帧：该帧占着写入槽直到写完，pi 照常执行这条命令，其响应被丢弃。命令期限到时该帧仍未写完（不论调用方是否还在等待），说明管道里可能已有半帧：Go 杀掉 pi，之后的写入立即失败，退出事件说明 pi 停止读取输入、会话已关闭。

pi 退出时，Go 先回收进程，再最多等待 2 秒，让 stdout 和 stderr 读到 EOF；后代进程可能仍持有这两个管道。交付顺序为：pi 退出前写出的响应和记录，然后是 stderr 诊断，最后是退出。响应已经到达的调用拿到该响应；没有响应的调用收到退出错误，其中包含 stderr 末尾。被 2 秒上限截断的半行会被丢弃，退出之后不再交付任何记录或诊断。

### 运行时故障分类

每个 manager 在内存中保留最近 128 条 RPC 故障分类。包级函数 `agent.RuntimeDiagnostics` 返回按记录顺序排列的独立快照（JSON 固定字符串数组，无记录时为空数组），不清空缓冲区，不写入磁盘，也不上报。`Desktop.RuntimeDiagnostics` 仅在设置中显式生成预览时提供该快照。预览拒绝未知分类或超过 128 条的数组，按原顺序显示分类，并仅在用户另行点击复制时复制显示的文本。离开诊断页面或关闭设置即丢弃预览。含路径的旧版报告与此功能独立。取值仅限：

- `oversized_record`：stdout 行读取器拒绝超长记录。
- `malformed_record`：无法解码记录头部。
- `malformed_response`：响应头部解码成功，但无法解码响应本身。
- `response_deadline`：帧写入完成后，等待响应时上下文期限到达（包括调用方设置的更早期限）。
- `unexpected_exit`：处理进程退出时，manager 仍持有该会话，且已在成功发布启动事件（包括伙伴事件）后将其标记为就绪，不区分退出状态。

这些分类并非完整的故障历史。普通取消、命令被拒绝和写入失败不直接分类。退出分类不包含启动失败，也不包含主动关闭、应用退出、会话交接或删除时在退出处理前已解除归属的会话。缓冲区不包含原始记录、路径、命令、错误消息、凭据或标识符；供退出消息使用的现有 stderr 尾部独立于此缓冲区。

### bridge 握手

每个会话都加载内置 bridge，且只有 bridge 报告启动完成后会话才算就绪（ADR-030）：

- `Manager.Start` 每次启动前都用 `bridge.Ensure` 写出 bridge；文件已是最新时只是一次内容比较。失败时 Start 报 `brandy's bridge is not available: <错误>. Free disk space or fix the permissions of <data>/extensions, then start the chat again`。
- bridge 在 `session_start` 开头用 `typeof` 检查 pi 是否提供它调用的每个 API（`internal/bridge/bridge.ts` 的 `missingApis`）。缺少时把状态 `brandy-agent:bridge` 设为 `{"missing":[...]}` 并停止；否则在最后一条语句设置 `{"missing":[]}`，所以这一帧也说明初始化没有抛错。
- pi 先运行 `session_start` 再响应 RPC，所以这一帧先于 pi 的第一个响应（即结束 Start 的 `get_state` 响应）到达；该响应到达时 Go 在读取协程中封存握手（`processOptions.onResponse`）。没有这一帧时 Start 报 `brandy's bridge did not start in pi <版本> (bridge <n>): <bridge 自己的第一条 extension_error（按 `-e` 路径匹配），或 "no handshake before get_state">`；`missing` 非空时报 `pi <版本> lacks APIs brandy's bridge needs: <列表> (bridge <n>)`。每条信息都说明如何恢复，页面按界面语言显示（`frontend/src/lib/start-errors.ts`）。pi 随即关闭，不回退、不重试。
- 版本取自 pi 探测报告的版本（`PiResolver.Resolve`），bridge 不上报 pi 版本。
- Go 在会话的整个生命周期内（分叉、克隆和重新加载都会再次运行 `session_start`）消费 `brandy-agent:bridge`，从不转发。分叉和克隆不再检查。
- `pi.on` 和 `pi.registerCommand` 在扩展加载时运行；缺少它们时加载失败，pi 退出或报告 `extension_error`，Start 报告该错误。
- 保留三种降级：没有 `ctx.modelRegistry.streamSimple` 时不生成标题，自动授权的 AI 判断改为询问；没有 `ctx.navigateTree` 时导航命令报告 `Tree navigation needs ctx.navigateTree, which this pi does not provide`；没有 `ctx.modelRegistry.refresh` 时刷新模型列表会保留会话启动时的模型快照。
- 仅测试用：`BRANDY_AGENT_TEST_EVENTS=1` 时 bridge 统计收到的 pi 事件，通过状态 `brandy-agent:bridge-events` 上报（`session_shutdown` 期间还写入同类型的会话条目）。Go 为每个会话把该变量设为空，覆盖用户环境；只有未导出的测试钩子会把它设为 1；该状态在任何情况下都被丢弃。

## 增量合并

pi 的文本和工具调用参数按 token 发送。直接转发会造成大量 React 更新。

`coalescer` 每 16 ms 合并一次：

- `text_delta`、`thinking_delta` 和 `toolcall_delta` 按会话、类型和内容索引合并。
- 合并后的工具调用参数增量保持 pi 自己的 `message_update` 形状，带上 pi 最后一次发送的顶层 `usage`；pi 没有发送时省略该字段，不会写成 `null`。
- 非增量事件先 flush 待处理增量，再按顺序转发。
- 会话的所有事件都经过 coalescer：记录、扩展 UI 请求和状态事件（`starting`、`ready`、`exited`）。非记录事件是 flush 点，不会抢在它之前的记录和文本前面。
- 会话结束、工具调用开始和结束时强制 flush。

前端收到的 `text` 和 `thinking` 事件只包含增量。工具调用参数增量以 pi 的 `message_update` 记录到达；页面在参数流式传输时不显示参数，这类记录没有带来新的用量时不更新 store。完整消息以 `message_end` 到达。

### 送达保证

- **顺序。** 每个会话的事件按 pi 写出的顺序到达页面，只走一条路径：进程读取器、`coalescer.Push`、coalescer 的单个 goroutine，然后是 `AgentEvent.Broadcast`。审批请求之前写出的文本先于它到达，`exited` 最后到达。合并只会在不同内容块之间改变顺序，页面按索引区分内容块。
- **运行期间不丢失。** 2048 条的队列满时 `Push` 阻塞，不丢弃。队列及其背压由所有会话共享：队列满时，每个会话的读取器都要等待，而不只是繁忙的那个。等待审批的会话或停止写出的 pi 不发送任何事件，也不拖住任何会话。
- **关闭。** `coalescer.Close` flush 待处理增量。manager 关闭时仍在通道中排队的事件会被丢弃。
- **Go 到页面。** `Broadcast` 从不阻塞。页面加载完成后，事件先在 mygo 的 outbox 中、再在 webview 的脚本队列中无上限排队。文本、思考和工具调用参数增量在两个 flush 点之间按内容块合并；flush 点是 16 ms 的 tick，或任何会话的任何其他事件。因此一阵密集的其他事件也会提高增量事件的频率。其他事件不合并，例如 `tool_execution_update`（pi 会节流 bash 更新）。
- **会丢弃的上限。** 页面加载或重新加载期间，mygo 最多保留 1024 条事件，超出时丢弃最早的。有启动正在进行时，页面为每个未知会话 id 最多保留 256 条事件（见前端状态）；超出的事件会被计数，接管后的会话显示提示，页面记录一条 `console.warn`。这两种丢失都无法恢复：pi 没有读回扩展状态或 widget 的命令；页面重新加载时会停止前一个页面的会话，而不是重新接上它们（ADR-039）。
- **没有序号或重新同步。** 页面加载完成后，Go 到页面的路径上没有需要检测的缺口；会话不会比它的页面存活更久（ADR-039），因此没有需要重新同步的内容。

## 前端状态

`frontend/src/store/chat.ts` 保存每个会话的状态：

- 会话条目、实时助手块、工具运行记录。
- 模型、思考级别、自动压缩。
- 草稿、附件、对话框、状态和 widget。
- 事件队列和孤儿事件。

事件处理：

1. 按 `sessionId` 找到会话。
2. 找不到且有启动正在进行时放入 `orphan`（每个会话 id 最多 256 条），等待会话 id 就绪后重放。超出上限的事件会被计数；接管后的会话把计数记在 `droppedEarlyEvents`，对话记录显示提示，页面记录一条 `console.warn`。没有启动在进行时直接丢弃。
3. 关闭的会话 id 记入 `closedSessions`。迟到事件直接丢弃。
4. 文本增量更新实时块。
5. 消息结束追加到条目。
6. 工具事件更新工具卡片。

会话启动可能在 id 就绪前收到事件。`orphan` 队列解决这个时间差。页面只有在 `startSession` 返回时才知道新会话的 id，因此无法区分本页启动的早期事件和重新加载前的页面中的会话在停止前发出的事件。未知 id 的事件只在有启动进行时缓存，每个 id 最多 256 条；所有启动结束后清空队列，已接管的会话先取走自己的事件。会话在启动完成前被关闭时，迟到的启动结果会立刻 `closeSession`，pi 进程不会残留。每个历史会话占位都带有启动令牌，关闭并重新打开后，只有最新一次启动能接管占位。

`frontend/src/lib/transcript.ts` 把条目、实时块和工具运行记录转换成显示项。工具结果按 id 配对。扩展 `custom_message` 按顶层 `content` 渲染。

会话列表使用 TanStack Virtual。只渲染可见区域和 overscan。

### 应用外壳

`frontend/src/app/App.tsx` 把窗口各部分连接起来，并排布侧边栏、顶栏、对话区和更改面板。每项职责是 `frontend/src/app/` 下的独立模块，不挂载整个窗口也能测试：

| 模块 | 负责 |
| --- | --- |
| `use-app-boot.ts` | 启动：`load()` 读取启动数据，并在用它首次渲染之前应用平台、尺寸和语言；pi 状态事件；设置文件提示；主题、配色和面板宽度及其乐观保存；每个应用会话一次的 pi 配置检查；在页面外打开的链接点击。 |
| `use-session-restore.ts` | 把打开中的已保存会话恢复为未启动状态并启动上次显示的那个，以及开发用深链接（`?session=`、`?prompt=`）。 |
| `use-project-trust.ts` | 信任决定及其对话框：会话启动前的 `ensureTrust`、「检查信任」触发的 `requestTrust`，以及让更改面板和工作树对话框重新读取信任的修订号。 |
| `use-app-panels.ts`、`PanelShells.tsx` | 侧边栏和更改面板的布局（`lib/panel-layout.ts`，按 `lib/panel-widths.ts` 中保存的宽度）、遮罩、错误边界、调整宽度的手柄（`components/PanelResizer.tsx`），以及关闭时焦点去向。 |
| `use-session-actions.ts` | 会话编排：选择项目，新建、打开对话并发送消息，以及对当前对话的各项操作（每项都报告结果）；运行结束通知；把会话文件移到废纸篓。 |
| `use-app-dialogs.ts`、`AppDialogs.tsx` | 哪个对话框打开、它持有什么（压缩或精简对话框所属的对话、待删除目标、计划审阅草稿），以及这些对话框本身。 |
| `commands.ts`、`use-command-wiring.ts` | 命令表（ADR-041）及其与原生菜单事件、窗口按键（含 Esc）和命令面板行的连接；查找和回复跳转信号。 |
| `ChatArea.tsx` | 顶栏下方的一栏：横幅、会话记录或起始页、扩展状态、排队消息、交互坞和输入框。 |

这些模块都不订阅 store；App 读取会话外壳（`store/session-shell.ts`）并向下传递，因此流式增量只让会话记录重新渲染（`App.streaming.test.ts`）。

### 渲染错误

一个区域的渲染错误不能让整个窗口变白。`frontend/src/components/ErrorBoundary.tsx` 包含错误边界（React 类组件）、各类兜底界面和 `DialogBoundary`。边界捕获子树渲染、effect 和构造函数中抛出的错误，也包括通过 portal 渲染的子树。它不捕获事件处理函数和 Promise 中的错误；这些代码自己捕获并显示 toast。

| 区域 | 兜底界面 | 何时重置 |
| --- | --- | --- |
| 根（`app/root.tsx`，在所有 provider 之外） | 整窗：重试、重新载入窗口、复制详情 | 重试 |
| 对话记录 | 对话区域内的面板提示 | 当前会话变化 |
| 对话记录行 | 单行提示「无法显示这条消息」 | 该行数据变化（流式中的行在下一个增量时重试） |
| Markdown 块 | 按纯文本显示该块，并附说明 | 文本变化 |
| 工具卡片 | 写明工具名的单行提示 | 工具块变化 |
| 扩展状态栏 | 不显示（错误仍会记录） | 状态或组件变化 |
| 审批面板（`DialogDockBoundary`） | 带「取消请求」的提示，pi 不会一直等待 | 下一个请求 |
| 侧边栏、顶栏、输入框、右侧面板 | 原位置的面板提示；侧边栏和面板还提供隐藏/关闭 | 重试；右侧面板在项目或会话变化时也会重置 |
| 每个 App 级对话框（`DialogBoundary`） | 仍可用 Esc 关闭的对话框 | 关闭后重新打开 |

重试后、数据未变时再次失败，区域兜底界面会改用需要重新启动的文案（重新载入窗口）。新数据一来就失败，算作第一次失败。设置、pi 配置、MCP 和模型选择使用 `config` 类型：文案说明设置文件中可能有 brandy 无法显示的值。

根的「重试」会重新挂载 `App`。必须保留的状态都在 React 之外：

- `useChat` 保存会话、当前会话、各会话草稿，以及新对话的草稿和权限模式（`blankDraft`、`blankMode`）。
- `startAgentEvents()` 在首次渲染前为每个页面订阅一次 pi 事件，兜底界面显示期间事件照常到达。
- 设置提示和 pi 配置检查每个页面只运行一次（`App.tsx` 的模块作用域）。

重新挂载后，工作区选择由 `bootstrap` 重新计算，并回退到 `settings.lastWorkspace`。当前会话保留。面板选中的标签页和打开的对话框会重置。「重新载入窗口」会重新加载页面：Go 停止所有会话的 pi 进程（ADR-039），页面像启动时一样恢复打开列表；选中会话的启动会等待同一文件的旧进程退出。

恢复（`useRestoreOpenSessions`，#32）使用会话 store 维护的两条 WebView 存储记录：`brandy-agent:last-session` 是选中的已保存会话文件，`brandy-agent:open-sessions` 按顺序记录所有打开中的已保存会话文件（包括未启动的；新对话在其文件存在后才列入）。store 只在恢复读取旧列表之后才写入打开列表（`trackOpenSessions`），所以正在启动的页面的空 store 不会覆盖它。恢复读取每个列出文件的摘要，同时最多读取四个（`RESTORE_READS`），列表较长时也不会一次打开所有文件；把找到的加为 `dormant` 会话（`restoreDormant`：列出，但不启动 pi，也不读取会话记录），其余的去掉并显示一条警告提示，然后在对其项目执行 `ensureTrust` 之后，只通过 `openSummary` 启动选中的会话；项目仍在等待信任决定时，它保持未启动。如果用户在此之前显示了另一个会话，或开发用深链 `?session=` 打开了会话（App 在挂载时读取一次深链，早于深链 hook 把它从 URL 中去掉），恢复的会话保持未启动。用户打开未启动的会话时，它就地启动（`selectOpenSession` 先执行 `ensureTrust`，再重新读取该会话并执行 `openSummary`；信任对话框打开期间被关闭的会话保持关闭）；`setActive` 拒绝未启动会话的键，关闭当前会话和选择项目也都不会显示未启动的会话，因为显示它就会启动 pi。因此重新载入后，恢复的列表最多启动一个 pi 进程。显式关闭会把文件从打开列表中去掉；在选择订阅者执行后，仅当选中记录仍与被移除会话的当前路径匹配时才清除它。启动时恢复失败，仅当选中记录仍与最初的恢复目标匹配时才清除记录。

错误用 `console.error` 输出，并保存在内存中（`lib/ui-errors.ts`，最近 20 条，连续重复合并计数）。每条记录包含时间、区域、错误类型、脱敏后的消息（引号内文本、JSON 片段、路径和 URL 替换为 `…`，最多 160 个字符）和最多 8 个组件名。记录不含 props、条目数据和堆栈帧。「复制详情」以及「设置 → 诊断 → 复制报告」会把记录加入支持报告（`lib/support-report.ts`）。没有文件日志。全局 `error` 和 `unhandledrejection` 监听只做记录。根的 `onCaughtError` 不做任何事，因此每个被捕获的错误只由其边界记录一次。

## 首屏

brandy 不等待 pi 重建上下文。打开会话时：

1. 从 pi session JSONL 的末尾读取活动分支最新的一页（ADR-031）。
2. 构建这一页的行。
3. 显示消息、工具结果、压缩摘要和分支摘要。pi 的 `context_edit` 条目连同目标一起传给页面，页面据此标记被 pi 移出模型上下文的内容（ADR-035）。bridge 的 `brandy-agent-delete` 记录像其他自定义条目一样传给页面，页面据此折叠用户删除的消息（ADR-037）；它的 `brandy-agent-slim` 记录显示为一行「上下文已精简」（ADR-040）。
4. 同时启动 pi 进程。

读取上限：

- 单个显示页：1,000 个条目或 2 MiB 的行，至少一个条目，按 64 KB 块反向读取。页满时向前扩展到其工具结果和审批对应的调用，最多到上限的两倍。第一页还会回溯到最近一个带提示词快照的压缩（上下文构成）和最新的待办列表（`todoSnapshot`），或者到根。`ReadEarlier` 接收游标 `{before, offset, header}`，会话头、偏移处的行首或该处的 id 不一致时返回 `session history changed`。
- 会话正文搜索：每个会话 2 MiB，额外读取 1 字节检测超限。列表记录已超限的文件不搜索正文。
- 摘要扫描：每个文件读取 4 MB 前缀，用于会话头、第一条用户消息和伙伴标记。
- 会话标题：取整个文件中最后一条 `session_info` 记录，与 pi 的 `getSessionName` 相同；名称为空时回落到按文件顺序第一条有文字的用户消息；两者都没有时标题为空，前端按界面语言显示「新对话」。前缀之后的部分按 64 KB 块反向扫描，只有包含 `"session_info"` 的块才切分成行；超过 1 MB 的行和没有结尾换行的最后一行跳过。会话列表排序并截断后，只为返回的行扫描尾部。
- 摘要缓存：按路径、cwd、mtime 和 size 命中。
- 打开中的会话标题：转录带 `name`（只含显式名称，未命名或已清除时为 `""`）和 `firstMessage`（按文件顺序，规则与列表相同）；前端显示 `name || firstMessage || "新对话"`（`frontend/src/lib/session-title.ts`）。store 保存 pi 报告的名称，名称为空时也照用；新对话的 `firstMessage` 取自第一条用户消息。
- 搜索读取不修改会话文件。

pi 仍然是模型上下文的权威来源。brandy 读取这些文件只用于显示。

## 档案与数据所有权

brandy 使用以下档案路径：

- `~/.brandy-agent/settings.json`：brandy 应用设置。文件不存在时使用默认设置。应用不查找或导入其他安装的设置。每次保存都持有 `settings.json.lock` 重新读取文件，多个 brandy 进程会保留彼此的修改。无法解析的文件保留为 `settings.json.corrupt-<时间>`（Bootstrap `settingsRecovery`、Diagnostics `settingsBackup`）；无法读取的文件从不被覆盖（Bootstrap `settingsLoadError`）。
- `~/.brandy-agent/agent/`：brandy 启动的 pi 使用的个人档案，包括 `settings.json`、`auth.json`、`models.json`、`mcp.json`、`AGENTS.md`、`SYSTEM.md`、`APPEND_SYSTEM.md`、`extensions/`、`skills/`、`prompts/` 和 `trust.json` 等。brandy 把伙伴文件放在其中的 `agents/`，索引放在 `companions.json`。
- `~/.brandy-agent/sessions/`：pi 写入新会话 JSONL 的目录，也是历史列表和搜索的数据来源。

brandy 只为自身进程和子进程设置 `PI_CODING_AGENT_DIR` 和 `PI_CODING_AGENT_SESSION_DIR`。诊断、配置读写、模型发现、登录和 RPC 使用同一档案。「设置 → 诊断」显示 brandy 档案和应用设置路径；「设置 → pi 配置 → 默认值」显示 agent 目录和配置文件路径。

终端 pi 的个人配置、登录凭据和旧会话留在原处，不会导入。brandy 不显示终端 pi 的旧会话。请在 brandy 中重新登录或配置模型。

pi 仍在工作目录及其上级目录中搜索 `AGENTS.md`；工作目录在用户主目录下时，搜索范围包括 `~/AGENTS.md`。此搜索不取决于项目信任。项目受信任时，项目的 `.pi/SYSTEM.md` 和 `.pi/APPEND_SYSTEM.md` 仍可按 pi 的原有优先级覆盖对应的个人文件。pi 也仍会发现跨工具的 `~/.agents/skills`。此机制不改变 `HOME` 或环境密钥，不是文件系统沙箱。

pi 拥有：

- 会话文件。
- 登录状态。
- 模型配置。
- 扩展、技能和提示模板。
- pi 的信任记录。

brandy 拥有：

- `~/.brandy-agent/settings.json`。
- `~/.brandy-agent/agent/companions.json`。`agents/` 中的伙伴文件与 pi 的 agent 类扩展共用。
- `~/.brandy-agent/extensions/` 中的内置 bridge。
- 系统配置目录的 `brandy-agent` 子目录内的 `window-state.json`。Windows 的 WebView2 使用单独的 `~/.brandy-agent/WebView2` 目录。
- WebView 本地存储中的草稿和最近会话记录，不在 `~/.brandy-agent/` 备份范围内。

brandy 只在应用中的明确用户操作下写入 pi 的 `mcp.json`、`settings.json` 和 `models.json`。写入是原子的，并保留 brandy 未编辑的字段。删除会话时，brandy 把文件移到系统废纸篓。

brandy 写入的每个文件都经过 `internal/atomicfile`（[ADR-023](decisions.zh.md)）：在同一目录写临时文件并落盘，设置权限，改名替换旧文件，再对目录落盘（Windows 除外）。对 pi 的 `settings.json`、`models.json` 和 `mcp.json` 的读改写持有 `<文件>.lock`，即 pi 为其设置使用的锁目录。`atomicfile` 自身从不跟随符号链接，由调用方决定：

- pi 的个人 `settings.json`、`models.json` 和 `mcp.json`：解析链接并替换其目标，dotfile 链接照常可用。
- 项目的 `.pi/mcp.json`：解析目标，目标必须在工作区内；锁和写入都使用这个检查过的目标。
- 伙伴文件：用户文件解析链接并替换其目标；项目文件的目标必须在包含其 `.brandy-agent` 的文件夹内。新建或改名的文件以独占方式创建，从不替换其他文件。
- `~/.brandy-agent/settings.json` 和 bridge 扩展：替换路径本身。

替换产生的是新文件：旧文件的所有者、ACL、扩展属性和硬链接不会保留，只保留 brandy 设置的权限。

brandy 不写 pi 的 `trust.json`、`auth.json` 或会话内容。自定义提供商密钥写入 `models.json`；`PiConfig.Inspect` 只报告是否已保存密钥。

### 伙伴

一个伙伴就是一个 Markdown agent 文件，格式与 pi 的 agent 类扩展读取的相同（pi 的示例扩展 `subagent`；核心 pi 1.7 本身不读取 agent 文件）：YAML frontmatter 写 `name`（必需）、`description`、`model` 和 `tools`，正文是角色提示词。brandy 读取 `name`、`description` 和正文；`model`、`tools` 和其他键保留在文件中，但不应用。格式、发现、索引、编辑和迁移由 `internal/companions` 负责（[ADR-029](decisions.zh.md)）。

- 文件位置：用户的 `~/.brandy-agent/agent/agents/*.md`（即 `<PI_CODING_AGENT_DIR>/agents`），以及工作目录及其上级中最近的项目 `.pi/agents/*.md`。只认最近的一个项目目录，用户主目录下的 `~/.pi` 本身从不当作项目。只读取平铺的 `*.md`：不进入子目录，跳过点文件和 `SKILL.md`。指向文件的链接会被跟随。项目文件覆盖同名（`name`）的用户文件。不读取终端 pi 的 `~/.pi/agent/agents` 和 `~/.agents/agents`。
- 读取：按 pi 的规则切分（`Split`，与 `extractFrontmatter` 相同），YAML 用 `go.yaml.in/yaml/v3` 解析，`name` 和 `description` 在 pi 的 YAML 1.2 读法下必须是字符串。文件不超过 256 KiB，名称不超过 80 个字符，简介不超过 1000 个，提示词 1 到 16000 个码点。无法使用的文件连同路径和原因代码一起列出（`ListCompanions` 的 `issues`）；同一目录中名称已被占用的后一个文件报告为 `duplicate-name`。
- 索引：`~/.brandy-agent/agent/companions.json` 把伙伴 UUID 映射到文件名、项目文件所在的规范化项目 agents 目录，头像（不超过 96 KiB、128 × 128 的 PNG data URL），以及 `hide`，即该伙伴的对话不发送的 pi 系统提示词段（[ADR-033](decisions.zh.md)）。`hide` 可包含 `preamble`（pi 的开场白，或 `SYSTEM.md`）、`tools`、`rules`、`docs`、`addendum`（`APPEND_SYSTEM.md`）、`project_context`（各级 `AGENTS.md`）和 `skills`；当前版本不认识的名称被忽略。对话按 UUID 关联，改名不影响历史。手写的文件在第一次使用（`AdoptCompanion`）或保存前没有 UUID。索引不存在时视为空。无法解析的索引会阻止所有伙伴写入，直到用户选择「重置索引」，重置时把它保留为 `companions.json.corrupt-<时间>`；无法读取的索引从不被替换。
- 项目信任：项目受信任时才加载项目伙伴，`.pi/agents` 也是信任资源（见[信任](#信任)）。项目未受信任或资源有变化时，项目伙伴不显示，伙伴区会说明原因。
- 编辑：`Edit` 只改动 `name`、`description` 的值所在的行和正文。注释、空行、未知键、BOM 和 CRLF 换行都保留。结果必须读回新值，其他键必须解码为相同的值，注释行也必须不变；否则不写入，错误以 `edit it by hand` 结尾。保存时附带编辑器读到的文件 sha256，文件在磁盘上已变化时拒绝保存。改名会把文件改为新的文件名（NFC、大小写不敏感的冲突检查、独占创建）；链接文件保留原文件名。新伙伴创建在用户目录中。项目文件在 `trust.AfterAppWrite` 内写入，目标必须在项目内。删除会把文件移到系统废纸篓并删除索引条目。
- 迁移：设置版本 8 之前，伙伴保存在 `settings.json` 的 `companions` 中。启动时、绑定任何服务之前，`Store.Migrate` 为每个伙伴写一个文件和索引条目，保留 UUID、名称、提示词和有效的头像。名称已被占用的后一个伙伴改名为「名称 (2)」。设置中的列表原样保留，作为原始记录；所有伙伴都进入索引后设置 `companionsMigrated`。失败时保留已写入的内容，不设置标记；伙伴区显示错误和「重试」，重试会从中断处继续。成功之前，恢复伙伴仍只在设置列表中的对话会被拒绝，错误提示使用「重试」。无法解析的 `settings.json` 会被替换为默认值且标记已开启，只存在于该文件中的伙伴留在它的 `.corrupt-<时间>` 副本里。

新建伙伴对话时，agent manager 在启动 pi 之前解析 UUID（索引条目存在、文件可读、项目伙伴属于工作目录所在的受信项目），再把 UUID、目标 pi 会话 ID、索引路径、受信项目的 agents 目录交给 bridge；对话自己的伙伴是项目文件时，再附上该文件的 sha256。其他项目文件不计算哈希，所以无论项目有多少文件，环境变量都很小。只有存在受信项目 agents 目录或迁移尚未完成时，才从会话文件读取恢复对话的伙伴。启动参数和环境变量都不包含提示词原文。

bridge 使用只含伙伴 ID 的 `brandy-agent:companion` 自定义条目关联对话。pi 保存对话时一并保存该条目。恢复或切换会话时，bridge 读取目标条目，不复用进程启动时的伙伴关联。前端通过扩展状态事件收到正在使用的伙伴 ID，再在 `ListCompanions` 的 `known` 中查找；`known` 包含所有文件可读的已索引伙伴，不限当前项目。会话索引也在读取上限内从 JSONL 元数据提取该 ID，用于显示已关闭会话的头像。bridge 只在新会话启动时写入该条目，所以它总在索引前缀之内。头像只保存在索引中，不会发送给模型，也不会写入会话文件。

`before_agent_start` 重新读取索引和文件，固定本次运行的角色提示词，所以保存的修改从下一次运行起生效。bridge 按 pi 的规则切分文件，不解析 YAML。项目文件只有在哈希与 Go 启动时检查的一致时才使用；在 brandy 之外做的修改要等下一次启动及其信任检查。被暂停使用的项目伙伴不会被静默丢弃：bridge 对每个对话的每种原因发出一次警告通知。进程没有它的哈希时（扩展把进程切换到另一个项目伙伴的对话）提示「重新打开此对话后才会应用伙伴 <名称>」，文件已变化时提示「伙伴 <名称> 已变化，项目通过信任审核后才会再次应用」。页面按界面语言显示这些通知（`lib/bridge-notices.ts`）。`context_with_system` 只修改发出的请求，不修改 pi 持久化的系统提示词。没有屏蔽任何段时，它把角色提示词作为 `brandy-agent-companion` 段追加到首条系统消息。否则它还会从每条系统消息中去掉索引条目 `hide` 列出的段，包括 pi 在对话中途记录的段补丁；补丁去掉后既无段、文本也无工具变化时整条丢弃。屏蔽 `preamble` 时由角色提示词本身取代它，不加包裹标签。工作目录、计划模式段和其他扩展添加的段总是发送；工具声明不依赖 `tools` 段的文字，所以工具、审批和计划模式不受影响。其他扩展通过 pi 显式替换整条系统提示词时，它在 bridge 之后生效，并覆盖以上全部内容。删除伙伴后，对话仍在原项目历史中，bridge 不再追加提示词。普通对话不读取伙伴文件。信任和审批规则不变。

页面在启动、切换项目、做出信任决定、保存、删除、重试或重置之后，以及窗口的 `focus` 和 `visibilitychange` 事件时重新读取列表，所以手写的文件在窗口重新获得焦点时出现。不监视文件，也不轮询。

## 信任

`internal/trust/Inspect` 计算项目信任状态。

检查的资源：

- 项目根目录的 `.pi/settings.json`、`mcp.json`、`extensions`、`skills`、`prompts`、`themes`。
- `.pi/SYSTEM.md` 和 `.pi/APPEND_SYSTEM.md`。
- 项目根目录的 `SYSTEM.md` 和 `APPEND_SYSTEM.md`。
- 项目根目录和所有上级目录的 `.agents/skills`。
- 用户自己的 `~/.agents/skills` 被排除。
- 项目伙伴：项目根目录及其上级中最近的 `.pi/agents`，用户主目录下的 `~/.pi` 除外。核心 pi 1.7 不对这个目录做信任检查，由 brandy 检查自己对它的使用。已受信任且含有该目录的项目需要重新审核一次。

决定来源优先级：

1. brandy 保存的决定。
2. `~/.brandy-agent/agent/trust.json` 中最近的上级记录。不查找终端 pi 的信任文件。
3. 未决定，显示对话框。

`trust.Resolve` 是对话框（`Desktop.WorkspaceTrust`）和 `Agent.Start` 共用的唯一来源。两者都用工作区的规范路径（`internal/workspace`：绝对路径并解析符号链接）作为键，所以通过符号链接打开的工作目录与其目标共享决定。保存的决定为信任时，`Agent.Start` 加入 `--approve`；渲染进程无法请求它。pi 把它视为本次运行的临时批准。brandy 不写 pi 的信任文件。

信任项目时，brandy 把其需信任资源的指纹保存在 `settings.trustSnapshots`（`internal/trust/fingerprint.go`）。指纹覆盖每个资源名；对目录资源，覆盖其中每个条目相对资源的路径、文件大小和内容，以及符号链接目标。通过符号链接到达的目录按其所在位置遍历，所以编辑链接技能目录中的文件也算变化；每个真实目录只遍历一次，这也会终止链接循环。每个指纹有两个上限：最多读取 8 MiB 内容，之后的文件改用大小和修改时间；最多遍历 20,000 个条目，之后记录固定标记，超出部分的变化不会被检测到。任何差异（新增、删除、重命名或编辑资源文件）都会把决定变为未决定并标记 `changed: true`，对话框重新询问。

没有指纹的信任决定（设置版本 5 之前保存）和首次见到的 pi `trust.json` 批准会被沿用：`Resolve` 记录当前指纹（对 pi 批准还会记录 brandy 的信任决定），不弹窗。单独调用 `Inspect` 从不写入。brandy 自己编辑项目的 `.pi/mcp.json` 时，`trust.AfterAppWrite` 会刷新指纹，但仅当编辑前资源仍与指纹一致。

`--approve` 是完整信任。资源列表必须覆盖 pi 实际会加载的资源，否则会出现没有对话框的加载。新增 pi 信任资源时，同步更新 `internal/trust` 和测试。

`GitAllowed` 是同一状态在 Git 上的一面。只有当前有效的明确决定才让它为真：指纹一致的 brandy 信任决定，或 pi `trust.json` 对该文件夹或其上级目录的批准。没有需信任资源的文件夹对 pi 报告 `effective: true`，但在用户信任之前 `gitAllowed` 保持为假；之后 `Decide` 会记录“无资源”的指纹，所以之后新增资源时两者都需要重新确认。见 [Git](#git)。

## Git

brandy 只在用户信任的项目中运行 git（ADR-021），并且只通过 `internal/gitx/run.go`。`internal/gitx/entry_test.go` 解析每个非测试 Go 文件，其他位置出现以下情况时测试失败：`exec.Command`、`exec.CommandContext` 或 `exec.LookPath` 的程序是指向 `git`、`git.exe` 或以二者结尾的路径的字符串字面量，或同一包中声明的字符串常量；`exec.Cmd` 字面量的 `Path` 是这样的值；点导入 `os/exec`；这三个函数以直接调用以外的方式被使用。它是源码层面的防护，不是证明：运行时拼出的程序名或取自其他包常量的程序名能通过它。

`main.go` 把同一个判断传给两个服务：`trust.GitAllowed(workspace, agentDir, store)`，它是只读的 `Inspect`，从不沿用快照。`gitx.New(gitx.Gate{Allowed, Inherit})` 在每个方法中先用 `workspace.FindGitRepo` 找到仓库，再检查这个判断，通过后才运行任何命令：不在仓库中时 `Status` 返回 `isRepo: false`；项目未受信时返回 `needsTrust: true` 和仓库根目录；其他方法返回“not a git repository”或 `gitx.ErrUntrusted`。`Inherit`（`trust.InheritWorktree`）在 `worktree add` 成功后运行，为新路径记录源项目已批准的快照；保存失败时返回 `trustSaved: false`，不作为错误。`files.New(allowed)` 只在判断成立且找到仓库时用 `gitx.ListFiles` 列出文件，否则遍历文件夹；缓存以工作区以及列表的来源为键。

`workspace.FindGitRepo` 只读取文件系统。从文件夹开始逐级向上：通过 git 有效性检查的 `.git` 目录就是仓库（HEAD 是指向 `refs/` 的符号链接、`ref: refs/…` 或完整的十六进制对象 ID；共享 Git 目录下的 `objects/` 和 `refs/` 可访问），未通过的会被跳过；`.git` 文件不超过 1 MiB，内容必须是 `gitdir: <路径>`（只去掉末尾的 `\r` 和 `\n`）并指向有效的 Git 目录，否则查找结束且没有仓库；本身就是有效 Git 目录的层级是裸仓库。`commondir` 指出链接工作树的共享 Git 目录，同样只去掉末尾的 `\r` 和 `\n`；HEAD 中 `ref:` 之后只跳过空格、制表符、`\r` 和 `\n`，与 git 一致。`trust.Info` 给出 `gitRoot`；共享目录不在根目录下时还给出 `gitCommonDir`。

`run` 以 `git -c core.fsmonitor=false -c core.hooksPath=<os.DevNull> -C <dir> <args>` 启动，在开头的 `diff` 之后插入 `--no-textconv --no-ext-diff`，移除 `GIT_DIR`、`GIT_WORK_TREE`、`GIT_COMMON_DIR`、`GIT_INDEX_FILE` 和 `GIT_OBJECT_DIRECTORY`，设置 `GIT_LITERAL_PATHSPECS=1` 和 `GIT_TERMINAL_PROMPT=0`，除 `worktree add` 外的命令都设置 `GIT_NO_LAZY_FETCH=1`，命令超过 8 秒即终止。`commit` 之前加 `-c commit.gpgSign=false -c gc.auto=0 -c maintenance.auto=false`，之后加 `--no-verify --no-gpg-sign`（ADR-042）。`runInput` 通过标准输入把补丁交给 `apply`、把提交信息交给 `commit -F -`；其他命令不读取标准输入。`runCapped` 读取审查差异：保留标准输出的前 200 KiB，其余部分读完但不保留，git 不会因管道写满而阻塞。`-c` 通过 `GIT_CONFIG_PARAMETERS` 传给 git 自己的子进程。各子命令仍可能运行的内容（在 git 2.53 上核对）：

| 子命令（调用方） | 不加参数时会运行的仓库配置 | 由此阻止 | 信任后仍会运行 |
| --- | --- | --- | --- |
| `rev-parse`、`rev-list`（Status） | 实际上没有 | 仍然加参数 | — |
| `status`（Status；Revert、Hunks 和暂存写入的路径检查） | `core.fsmonitor`、`post-index-change` 钩子、clean 过滤器、子模块递归 | `core.fsmonitor=false`、`core.hooksPath` | clean 和 process 过滤器 |
| `diff HEAD --numstat`（Status） | `core.fsmonitor` | `core.fsmonitor=false`、`--no-textconv`、`--no-ext-diff` | clean 过滤器 |
| `diff HEAD -- <path>`（Diff） | textconv、`diff.external`、`diff.<driver>.command`、`GIT_EXTERNAL_DIFF`、`core.fsmonitor` | `--no-textconv`、`--no-ext-diff`、`core.fsmonitor=false` | clean 过滤器 |
| `ls-files --others`（Files） | `core.fsmonitor` | `core.fsmonitor=false` | — |
| `restore --source=HEAD --staged --worktree`（Revert） | `core.fsmonitor`、`post-checkout`、`post-index-change`、smudge 过滤器 | `core.fsmonitor=false`、`core.hooksPath` | smudge 和 process 过滤器 |
| `diff [--cached] --full-index --src-prefix=a/ --dst-prefix=b/ … -- <path>`（Hunks 和每次代码块写入） | 同上面的 `diff`；`color.*`、`diff.noprefix`、`diff.mnemonicPrefix`、`diff.context`、`diff.interHunkContext`、`diff.renames` 和 `diff.submodule` 会改变补丁格式 | 同上面的 `diff`，另加固定的格式参数 | clean 过滤器 |
| `apply [--cached] [--reverse]`（StageHunks、UnstageHunks、DiscardHunks） | `core.fsmonitor`、`post-index-change`；`apply.whitespace` 和 `apply.ignoreWhitespace` 会改动或拒绝行；在工作区中还有 clean 和 smudge 过滤器 | `core.fsmonitor=false`、`core.hooksPath`、`--whitespace=nowarn --no-ignore-whitespace` | clean 和 smudge 过滤器（仅工作区） |
| `add -- <path>`（StageFile） | `core.fsmonitor`、`post-index-change`、clean 过滤器 | `core.fsmonitor=false`、`core.hooksPath` | clean 和 process 过滤器 |
| `reset -q -- <path>`（UnstageFile） | `core.fsmonitor`、`post-index-change`；刷新暂存区时对 stat 信息已变的条目运行 clean 过滤器 | `core.fsmonitor=false`、`core.hooksPath` | clean 和 process 过滤器 |
| `rev-parse --git-path`、`ls-files --unmerged`、`diff --cached --name-only`、`config --get commit.gpgSign`（Commit 检查） | `core.fsmonitor` | 仍然加参数 | — |
| `commit -F -`（Commit） | `pre-commit`、`prepare-commit-msg`、`commit-msg`、`post-commit`、`reference-transaction` 和 `post-index-change` 钩子；签名程序（`gpg.program`、`gpg.ssh.program`、`gpg.x509.program`）；自动 `gc` 或 `maintenance` | `core.hooksPath`、`--no-verify`、`commit.gpgSign=false`、`--no-gpg-sign`、`gc.auto=0`、`maintenance.auto=false`；`commit.gpgSign` 为 true 时在运行 `commit` 之前拒绝 | clean 和 process 过滤器（刷新暂存区时，针对 stat 信息已变的条目） |
| `worktree list`（Worktrees） | 没有 | 仍然加参数 | — |
| `rev-parse --verify --quiet --end-of-options <rev>^{commit}`、`rev-parse --abbrev-ref HEAD`、`merge-base <id> <id>`（Review） | 实际上没有 | 仍然加参数；运行任何 git 之前先检查基准，之后的命令只使用对象 ID | — |
| `diff --name-only -z` 和 `diff --no-color --src-prefix=a/ --dst-prefix=b/ --unified=3 --inter-hunk-context=0 --no-renames --submodule=short <revs> --`（Review） | 同上面的 `diff`；以及 Hunks 一行所列的格式选项 | 同上面的 `diff`，另加固定的格式参数；超过 200 KiB 的输出被读完并丢弃（`runCapped`） | clean 过滤器（仅 `uncommitted`，它比较工作区） |
| `ls-files --others --exclude-standard -z`（Review，`uncommitted`） | `core.fsmonitor` | `core.fsmonitor=false` | — |
| `worktree add [-b]`（AddWorktree） | `post-checkout`、`reference-transaction`、`post-index-change`、smudge 过滤器 | `core.hooksPath` | smudge 过滤器 |
| 部分克隆中按需获取缺失对象（`diff`、`restore`、`status`、`worktree add`） | `core.sshCommand`、`remote.<name>.*`、凭据和远程助手 | `GIT_NO_LAZY_FETCH=1`（git 2.44 及之后），`worktree add` 除外 | 部分克隆中的 `worktree add` |
| `worktree remove`（RemoveWorktree） | 在该工作树中运行 `status`（`core.fsmonitor`、clean 过滤器） | `core.fsmonitor=false` | clean 过滤器 |

git 2.36 之前会把 `core.fsmonitor=false` 当作钩子命令 `false`，运行 `/bin/false`；2.36 及之后按布尔值读取。

## 审批和计划模式

`internal/bridge/bridge.ts` 是以 `-e` 加载的 pi 扩展。

审批：

- `tool_call` 事件里检查工具名和参数。
- 开关（开或关）在进程启动时确定。修改「使用 brandy 审批」只对之后启动的会话（新会话或重新打开的会话）生效，不推送给运行中的进程（#24）。分叉或克隆已打开的会话时，新会话在原会话的进程中运行，沿用原会话的设置。权限模式属于会话：默认权限（`smart`）、自动授权（`auto`）或完全权限（`allow`），保存为 `brandy-agent-permissions` 自定义条目，由 `/brandy-agent-permissions` 命令切换。全局设置只是新会话的默认值，不会影响正在运行的会话。
- `createPolicy(…).classify(name, input)` 是唯一的策略入口（#24）。它返回让默认权限询问的全部风险代码，以及自动授权不交给 AI 判断的全部底线代码；所有规则和所有路径片段都会检查。路径模块可注入，测试在 Linux 上用 `path.win32` 覆盖 Windows 规则（`C:\…`、`\\server\…`、反斜杠相对路径）。
- `tool_call` 中的顺序：计划模式拦截；开关关闭或完全权限直接运行；会话 grant 直接运行；没有风险代码直接运行；已保存的授权直接运行（ADR-043）；自动授权下，有底线代码则询问，命中 AI 放行缓存则运行，否则做 AI 判断（ADR-026）；没有 UI 时拦截；否则弹出审批对话框。
- AI 判断通过 `callModelOnce` 发送工具名、命令或 JSON 输入（2 KB，更长则以 `too_long` 询问）、风险代码、工作区、操作系统和最后一条用户消息（1 KB，在字符边界截断并标注 `[truncated]`）。只有严格的 `{"decision","risk","reason"}` 回答且为 `allow`、`low` 时才运行；它从不拒绝。超时（8 秒）、错误、被截断、为空或格式不对的回答、没有模型都会附说明询问。运行被停止（`ctx.signal`）时返回 `Cancelled.`，不弹对话框。
- AI 放行按 grant key 存在单独的内存表中，每次切换模式和会话启动时清空；相同调用在判断进行中共用一次判断。每次 AI 放行都会追加一条 `brandy-agent-approval` 自定义条目（`toolCallId`、`tool`、`risk`、`reason`、`model`、`cached`）。自定义条目不进入模型上下文；pi 以 `entry_appended` 推送它们，`transcript.ts` 按 `toolCallId` 挂到工具卡片上。
- 审批对话框是一个 `select`，标题首行为 `brandy-agent:approval`，第二行为一行 JSON（`tool`、`command`、`path`、`glob`、`risks`、`floor`、`judge`）。选项是协议值 `Allow once`、`Allow for this session`、`Always allow`（仅在有已保存授权、且调用可保存时提供）和 `Deny`。`DialogDock` 只渲染和翻译带标记的请求，其他 select 都是普通问题。
- 选择「本会话内允许」生成一个 grant key。会话内的 grant 存在内存中，切换模式后仍保留。
- 已保存的授权（ADR-043）：一个被明确信任的项目中的一条完全相同的 `bash` 或 `powershell` 命令，保存在 brandy 数据目录的 `approvals.json` 中（`internal/approvals`，权限 0600，带版本）。由 Go 写入；bridge 在每次需要询问的调用时读取，所以在设置中移除后，已打开的会话从下一次调用起生效。只有 `savable()` 成立时授权才生效、才提供「始终允许」：没有底线代码，唯一的风险代码是 `destructive:package_change`，且整条命令是项目内的 `npm`/`pnpm`/`yarn`/`bun` `install`/`add`/`remove`，只带注册表包名和允许清单中的选项（不含 `npm i` 这类别名、全局或其他目录选项、路径、本地 tarball 名称、URL、`*` 或 shell 语法）。触及项目以外的命令（`outside_command`，包括只读）和整机安装（`destructive:package_install`）从不保存。文件损坏或无法读取时一条都不应用，bridge 在每个会话中提示一次。只有对 bridge 提供了该选项的请求回答 `Always allow` 时，Go 才在 `RespondUI` 中根据它转发过的请求保存授权（键名精确匹配，从不采用页面提供的内容），然后才把回答交给 pi；若 pi 没有收到回答，Go 删除刚新增的授权。其他回答原样交给 pi。
- 没有 UI 时拒绝调用，无人值守时不会执行。

计划模式：

- 开启时把活动工具限制为只读集合。
- `tool_call` 再检查修改类工具和 shell 命令。
- 通过 `before_agent_start` 注入计划指令。
- 状态保存在 `brandy-agent-plan` 自定义条目中。`session_start` 恢复时只设置工具和状态，不追加条目。
- 把可批准的计划回复发布为 `brandy-agent:plan-candidate`（条目 id），在 `agent_end`、`session_start`、`session_tree` 和计划命令时重新计算，运行开始时清除。只有回复之后的计划条目或批准记录会使它失效，其他扩展的自定义消息不会。未触发重新计算就追加的条目（`!bash` 消息）可能留下过期的 id；批准它只会得到警告。
- `/brandy-agent-plan approve <entryId> [审阅 JSON]` 关闭计划模式，并以 `triggerTurn` 发送 `brandy-agent-plan-execute` 自定义消息，记录批准并在同一会话中开始执行（ADR-009）。计划审阅提交的内容（`{plan?, notes?}`）加入这条消息的模型输入和 `details`；计划回复本身不变。无法读取的审阅内容不会批准任何东西。

计划模式是规则保护。解释器命令和未知扩展工具可能绕过检查。ADR-009 和 ADR-010 记录了这个边界。

审查模式（ADR-044）：

- `Agent.StartReview({sessionId, target, base})` 是唯一入口。Go 从会话取得项目（`s.info.Cwd`），会话正在运行或压缩时拒绝，并通过与所有 Git 调用相同的信任检查，用 `gitx.Review` 读取差异。`base`（仅分支审查）为空、超过 200 字节、不是 UTF-8、以 `-` 开头、或含空白或控制字符时，在运行任何 git 之前就被拒绝；之后用 `rev-parse --verify --quiet --end-of-options <base>^{commit}` 解析，后续命令只使用对象 ID。审查内容：`uncommitted`（`HEAD` 到工作区，另加 Go 生成的未跟踪文本文件，最多 500 个；未跟踪的符号链接以 120000 模式显示其目标文字，从不跟随，链接目录下的文件不读取）、`staged`（`HEAD` 到暂存区；第一次提交之前从空开始）、`branch`（`merge-base(base, HEAD)` 到 `HEAD`）。
- 差异在 200 KiB 以内最后一个完整代码块之后截断；被截断的文件标为 `partial`，未包含的文件会被列出（100 个名字和总数）。某个未跟踪文件放不下之后，其余文件只列出、不读取。无论大小都无法显示的未跟踪文件（二进制、不是普通文件或链接、超过 2 MiB、无法读取）另列为 `skipped`，不设置 `truncated`。模型输入、「已请求审查」行和提示会分别说明属于哪种情况。
- Go 以 `prompt` 发送 `/brandy-agent-review start <json>`，并要求得到 `handled`。`Manager.Prompt` 拒绝任何以 `/brandy-agent-review` 开头的消息，页面因此无法用自己的差异或文件列表发起审查。`parseReviewRequest` 只接受 Go 发出的形状，且在 `REVIEW_LIMITS` 之内。
- 该命令等待空闲后开启审查模式：活动工具变为只读集合（与计划模式共用 `applyTools`）加上 `brandy_agent_review_verdict`；结论工具以 `defaultActive: false` 注册，审查以外在 `tool_call` 中被阻止。随后以 `triggerTurn` 发送 `brandy-agent-review` 自定义消息：内容是模型输入，差异位于 `<diff-NONCE>` 标记之间（每次审查一个随机值，差异无法闭合标记），仓库路径以 JSON 引号括起；`details` 携带不含差异的请求。`before_agent_start` 加入 `brandy-agent-review` 系统提示词段落。
- 审查期间，`tool_call` 在任何审批逻辑之前：只读集合以外的工具（即使被其他扩展激活）和计划模式会阻止的 `bash`/`powershell` 命令以 "Review mode: …" 阻止，从不询问。写入是自动拒绝，不是询问。结论工具不需要审批。其他调用（只读工具、只读命令）照常经过会话的审批；审查模式从不放宽审批或自动授权的底线（ADR-026）。
- 结论工具的 `execute` 运行 `validateVerdict`：键必须完全一致；`verdict` 为 `approve` 或 `request_changes`；`summary` 非空（4,000）；最多 50 条问题，`path` 必须是差异中显示的文件，`line`/`endLine` 位于同一个显示的代码块内，`severity` 为 `error`/`warning`/`info`，`title` 为单行（200），`body`（4,000）；摘要和正文中除换行和制表符外不得有控制字符，任何字段都不得有双向覆盖等格式字符（`\p{Cf}`）；`approve` 不能有 `error` 问题，`request_changes` 至少要有一条。拒绝时以工具错误把最多十条原因返回给模型；三次之后工具拒绝再被调用。
- 审查模式只在 `agent_settled`（或空闲时的 `cancel`）结束，而不是在收到结论时，所以同一轮中后面的调用不会以正常工具运行。结束时恢复保存的工具（或计划模式的集合），清除 `brandy-agent:review`，并追加 `brandy-agent-review-result` 自定义条目：`done` 带结论、`invalid` 带最后一次的原因、`missing`，或 `cancelled`（被中止的运行或 `CancelReview`）。审查模式不保存在会话中，重新打开的会话不会处于审查模式。brandy 本身不写会话文件；消息和条目由 pi 追加。
- 与计划模式一样，审查模式是规则保护：没有被识别为写入的命令仍可能写入。计划模式允许的脚本运行器和构建工具（`npm test`、`make`、`bun run build`、`go test`）仍然允许，它们运行仓库自己的代码，而这些代码可能正是被审查的更改写入的；差异中的文字可能诱导模型运行它们（提示词注入）。这些调用与任何运行一样由审批决定。

## 一次性模型调用

Go 从不在会话中调用模型（只为模型列表、关闭思考检测和语音合成解析提供商密钥，见[提供商模型列表](#提供商模型列表)和[语音合成](#语音合成)），pi 的 RPC 也没有补全命令，所以一次性模型调用由 bridge 通过 `ctx.modelRegistry.streamSimple` 发起（ADR-025）。`bridge.ts` 的 `callModelOnce` 是唯一入口：

- 使用会话当前的模型，费用由用户的提供商承担。没有模型或模型注册表时返回 `no_model`，不发请求。
- 只请求一次，不重试。`cacheRetention: "none"`，每次新的 `sessionId`；推理模型用 `reasoning: "minimal"`，并多给 1,536 个输出 token。
- 自身超时与调用方的信号合并；任一触发即停止，即使提供商不理会信号。
- `stopReason` 为 `error`、`aborted` 或 `length`、带 `errorMessage`、抛出异常或回答没有文字，都算失败。只取文字块。
- 不记录提示、回答或错误文字。这部分用量不计入会话用量。

自动生成会话标题是它的第一个使用者：

- `session_start` 一次性判定会话是否适用：`BRANDY_AGENT_AUTO_TITLE=on`，不是分叉或克隆，且还没有 `message` 或 `session_info` 条目（被清空的空名称也算命名过）。
- `agent_settled` 且 `aborted: false` 时发起调用，不等待它完成。输入是当前分支第一条用户文字和最后一条助手文字，各至多 1,500 个码点；图片、思考、工具调用、工具结果和伙伴提示词都不发送。两段文字不全时会话保持适用。
- `session_info_changed` 和 `session_shutdown` 会中止调用并结束适用状态。写入前，bridge 再确认没有 `session_info` 条目，然后调用 `pi.setSessionName`。Go 和前端像处理手动改名一样跟随随后的 `session_info_changed`。
- 失败不提示：不通知、不写条目、不记日志。标题保持为第一条消息。

自动授权模式的 AI 判断是它的第二个使用者，见[审批和计划模式](#审批和计划模式)与 ADR-026。

## 提供商模型列表

自定义提供商表单中的「获取模型列表」用表单草稿调用 `PiConfig.ListModels`（`internal/piconf/listmodels.go`，ADR-028）。请求由 Go 发出，密钥不会进入页面或页面的网络日志。

- API 类型：`openai-completions` 和 `openai-responses` 请求 `GET <baseUrl>/models`，带 `Authorization: Bearer <key>`，读取 `{"data":[{"id"}]}` 或顶层数组。`anthropic-messages` 请求 `GET <baseUrl>/v1/models?limit=1000`，带 `x-api-key` 和 `anthropic-version: 2023-06-01`，按 `has_more`/`last_id` 通过 `after_id` 翻页。其他类型不发请求，直接返回 `unsupported_api`；页面不保存这份列表的副本。
- 密钥（`configvalue.go`，沿用 pi 的规则）：输入的密钥去掉首尾空白；`$NAME`/`${NAME}` 读取 brandy 的环境变量，`$$` 和 `$!` 是字面量，变量未设置或为空时返回 `missing_env` 并附变量名。`!command` 形式的密钥或请求头返回 `command_value`，不会运行。编辑已有提供商且草稿密钥为空时，只有草稿基础 URL 与已保存 URL 同源才使用已保存的密钥（否则 `key_host_changed`）；勾选 `clearKey` 或新建提供商时不发送密钥。
- 已保存的 `headers`（按同样规则解析）和 `authHeader: true` 无论密钥来自哪里都只发往已保存的源，并像 pi 一样最后合并、覆盖 brandy 设置的请求头。模型级请求头被忽略。
- `urlOrigin`（`httpclient.go`）是唯一的同源规则：协议和主机名转小写，加上端口，缺省时补 443/80。它同时用于已保存密钥的规则和 `checkListRedirect`（最多 3 次重定向、同源、不含用户信息）。带用户信息或片段的基础 URL 返回 `invalid_url`。
- 代理和 TLS 与 pi 一致，不使用系统设置：`http_proxy`/`HTTP_PROXY`、`https_proxy`/`HTTPS_PROXY`（未设置时退回 http 代理）、`no_proxy`/`NO_PROXY`，大写变量未设置时使用 pi `settings.json` 的 `httpProxy`。Go 从不代理 localhost 和回环地址。根证书为系统根证书加 `NODE_EXTRA_CA_CERTS`；TLS 1.2 及以上。
- 限制：每次调用 20 秒（页面的中止信号可以更早取消），连接和 TLS 握手各 10 秒，等待响应头 15 秒，所有页面合计读取 16 MiB，Anthropic 最多 10 页，5,000 个 ID（超出时 `truncated`）。ID 去掉首尾空白，不超过 200 字节，不含控制字符，去重并排序；包含解析后的密钥、解析后的请求头值或其中以空格分隔的部分（例如 `Bearer` 后的令牌），且至少 16 字节的 ID 或名称会被丢弃；错误信息也会脱敏这些部分。
- 声明的参数（`listparams.go`，ADR-028 修订）：每个列出的模型带上条目声明的 `contextWindow`、`maxTokens`、`reasoning` 和输入模态。数字和推理标记取第一个存在且不为 `null` 的字段；无效值不设置，并在 `issues` 中加一条（字段、键路径、代码、JSON 数字文本）；`maxTokens` 大于 `contextWindow` 时丢弃并记为 `exceeds_context`。输入模态依次读 `modalities.input` 和 `architecture.input_modalities`：列表就是最终声明，只保留 `text`/`image`；其他形状跳过；两者都不是列表时 `supports_vision: true` 才生效。条目用 `json.Number` 解码，过大或带小数的数字按原文判断。
- 结果是问题代码（`ListModelsResult.problem`），附 HTTP 状态、提示和 `detail`：提供商自己的 JSON 错误信息（脱敏并截断到 300 个字符）或变量名。从不返回原始 Go 错误和 URL；这条路径不写日志。

## 语音合成

「设置 → 语音」通过 `PiConfig.Speak`（`internal/piconf/speech.go`，ADR-034）试听语音服务。请求由 Go 发往 `POST <base>/audio/speech`；页面只拿到音频，拿不到密钥。

- 连接：`models.json` 中的提供商由 `planList` 按模型列表请求处理，已存的密钥、`headers` 和 `authHeader` 只发往已存的源；`anthropic-messages` 返回 `unsupported_api`，条目不存在返回 `provider_missing`。独立地址按 `${NAME}` 读取请求中指定的变量；除非主机是 `localhost` 或回环 IP，否则必须指定（`key_required`）。不是变量名的值直接报错，不是问题代码。代理、TLS、重定向和脱敏与模型列表相同。
- 请求：`model`、`voice`、`input`、`response_format: "pcm"`，语速不为 1 时带 `speed`。文字为 1 到 4,096 个字符。
- 音频：`mygo.Channel` 上的 `SpeechChunk`，`[]byte` 以 base64 传输。第一块给出格式和采样率（24 kHz，或 `Content-Type` 声明的 8 到 48 kHz）。PCM 块都是完整的 16 位采样。按类型或 `RIFF`、`ID3` 文件头识别出的 MP3、WAV 作为一整块到达，最大 8 MiB。
- 限制：响应头 30 秒，每次读取 15 秒（发送数据块期间暂停），PCM 十分钟。页面积压超过 1 MiB 时通道等待。关闭通道或中止调用会取消请求的 context；两者并用需要 mygo 0.11（P-108）。
- 页面：`SpeechPlayer`（`frontend/src/lib/speech-player.ts`）在点击事件中创建，在同一个 `AudioContext` 上首尾相接地排入 PCM，并用 `decodeAudioData` 解码文件。流式音频攒够 0.4 秒或流结束（`flush`）时才开始播放。队列中还有待播音频时，新到的分块恰好从这段音频结束处开始；0.08 秒的提前量只用于从静音起播。队列见底后到达的分块重新缓冲，每见底一次缓冲量加倍，上限 2 秒（#292）。`finish()` 在最后一个音源结束、且设备把它播完之后才完成：等待此刻读取的 `outputLatency` 加 `baseLatency` 再加 0.07 秒，最多 1 秒；没有报告延迟时等 0.25 秒。在 `onended` 时立即关闭上下文会切掉最后一个音节（macOS 上延迟约 0.18 秒）。`close()` 不等待。音频上下文无法启动时 `ready()` 拒绝；`feedSpeech` 在请求音频之前等待它。`playSpeech`（`lib/speech.ts`）向它供数据，音频播完后完成。
- 朗读：`readAloud`（`lib/read-aloud.ts`）是一个模块级 store，同一时刻只朗读一条回复。`speechText`（`lib/speech-text.ts`）解析回复的 Markdown（带 GFM 的 `mdast-util-from-markdown`，即 Streamdown 渲染所用的解析器），读取语法树中的段落、标题、列表项和表格行。代码块（围栏或缩进，包括引用和列表里的）、原始 HTML 和注释、图片、链接定义以及文字只是地址的链接都不读，因此读者不当作正文看到的内容不会到达语音服务。该模块在首次开启朗读时加载，加载完成后才显示按钮。`speechChunks` 在句末把它切成不超过 500 字符的分段。所有分段进入同一个播放器。前一段开始播放后才请求下一段（`SpeechPlayer.reached`），因此最多预取一段。某一段失败时弹一条提示并停止，不重试。`App` 把已保存的 `settings.speech` 传给 `configure`，并在所显示的会话变化时调用 `reset`。
- 保留的音频：store 在页面内存中按分段保留最近朗读的那条回复的音频，上限 32 MiB。键由回复 id、朗读文字、服务、模型、音色和语速组成。再次朗读同一条回复时播放已保留的分段，只请求缺失的分段。朗读另一条回复会替换它；切换会话或关闭朗读会丢弃它。失败或中途停止的分段不保留。不写入磁盘，Go 不保留任何音频。
- 语音会话：codec.cpp 的扩展，由 MOSS-TTS-Realtime 提供，不属于 OpenAI API。各自独立的 `/audio/speech` 请求每次都让声音从头开始，听起来就是回复的两段衔接处语调重置。会话把此前各轮的文字和音频留作上下文。`SpeechSessionOpen` 请求 `GET <base>/audio/capabilities`，应答 `sessions: true` 时用 `POST <base>/audio/sessions` 打开一个绑定该音色的会话。带 `SpeechRequest.Session` 的 `Speak` 把文字作为下一轮发到 `<base>/audio/sessions/<id>/speech`，不带 `voice`，不带用户文字，并指定 `stream_format: "sse"`：超出服务单轮上限（512 个音频帧，约 40 秒）的一轮会在流中途被截断，只有事件流会说明这一点。失败的一轮返回问题 `speech_session`。`SpeechSessionClose` 取消当前一轮并删除会话；被取消的一轮尚未结束时服务应答 409，此时会再次请求。`readAloud` 在一次朗读需要请求第一个分段时为这条回复打开一个会话，朗读结束或停止时关闭，因此会话里只有正在朗读的这条回复，对话自己的语音历史（如果有）不受影响。会话中的分段更小（`SESSION_CHUNK_COST`：约 80 个汉字或假名，或 240 个其他字符，约为单轮上限的一半）。明确应答没有会话的服务（404、405、501，或 `sessions: false`）按原方式朗读，设置变化之前不再询问。无法作答的服务（不可达，或应答 503 等错误）这一次走无状态接口，下次朗读时再询问。会话打不开，或某一轮在出声之前被拒绝时，这一段和之后的分段回落到无状态接口。某一轮在出声之后失败时，朗读结束并弹出提示，因为重新请求会把开头读两遍。只有已知没有会话的服务，才逐段重放已保留的音频并请求其余分段。其他情况下只整体重放：所有分段都已保留，并且都是同一个会话的各轮，此时不开会话也不发请求。中途停止的回复、在服务无法回答是否有会话时以无状态方式读完的回复、以及某一轮被拒绝后中途离开会话的回复，都会先重新询问服务、按结果重新分段，再从头朗读。否则之后才请求的分段可能成为新会话里没有前文的一轮，并且是可能超出单轮上限的无状态分段大小。窗口关闭后遗留的会话在服务端空闲 15 分钟后过期。
- 自动朗读：`readAloud.follow` 在一次运行输出的同时朗读它（`runFollowing`）。运行中的每条消息每增长 24 个字符重新解析一次；`sentenceEnd` 给出最后一个完整句子的结尾，在它之前且尚未取走的文字并入待读文字。循环取用时，一个分段就是当时全部待读的文字，不超过一个分段的大小，因此请求某一段期间到达的句子会一起发出。整次运行共用一个 `SpeechPlayer`；服务有语音会话时共用一个会话，每个分段是它的一轮：声音从过渡话延续到工具步骤之后的回复。会话拒绝某一轮时，与手动朗读一样回落到无状态接口。未写完的 Markdown 在写完后读法可能不同（例如尚未闭合的强调标记）；已取走的内容不再是文字的开头时，从下一句继续，不重读。消息之间按时间区分：只取消息发出之后才开始的消息的文字，已结束的消息只取一次。webview 可能不允许音频上下文在没有用户手势时启动，而回复是在发送消息的那次手势之后才写下的，因此 `prime()` 在这次手势之内、任何等待之前创建播放器，`arm` 把它绑定到对话。第一条消息发出时对话还没有 key，所以预备好的播放器在 key 确定后才绑定，并且不受新对话出现时触发的 `reset()` 影响。回复输出期间它的音频上下文保持运行。
- `SpeechVoices` 读取 `GET <base>/audio/voices`：数组，或对象中的 `voices`、`custom`、`data` 数组，按此顺序合并并去重（codec.cpp 在 `voices` 中列内置说话人，在 `custom` 中列已注册音色，并在 `data` 中重复后者）；元素为 ID，或带 `id`/`voice_id`、可能还有 `name`/`display_name` 的对象。每个音色是 `{id, name}`：请求发送 ID，名称与 ID 不同时用于显示。同一音色被列出两次时，取第一次缺少的名称；这个接口是可选的，失败时音色手动输入。
- 选项存在 `settings.json` 的 `speech` 中（`settings.Speech`）：`providerId`，或 `baseUrl` 加 `keyEnv`，以及 `model`、`voice`、`speed`（0.25 到 4）和目前尚无读取方的 `enabled`。`Normalize` 去除首尾空白，拒绝不是变量名的 `keyEnv`，并把越界的语速恢复为 1。

## 安全边界

- 项目信任控制项目资源是否加载，以及 brandy 是否在项目中运行 Git。
- 审批控制单次工具调用。已保存的授权（ADR-043）只覆盖一个受信任项目中的一条完全相同的项目内包命令，从不覆盖底线上或触及项目以外的调用。
- 计划模式控制当前会话是否允许修改。
- 审查模式把一次运行限制为只读，并在页面显示前核对结论（ADR-044）。
- 系统权限、容器和虚拟机才是隔离边界。

其他事实：

- 凭据只由 pi 保存。Go 只为用户发起的请求在内存中解析自定义提供商的密钥：获取模型列表、关闭思考检测和语音合成；除更新检查外，Go 不发出其他网络请求。
- 诊断不包含 prompt 或会话内容。
- 文件预览和未跟踪 diff 会解析符号链接，并检查工作区边界。
- Markdown 远程图片会直接加载，ADR-019 记录了这个取舍。
- 渲染进程可以调用所有导出的 IPC 方法。新增方法时检查最小权限。

## 性能约束

ADR-013 把性能作为验收条件。

主要手段：

- 16 ms 增量合并。
- 虚拟化会话列表。
- 会话记录增量折叠：流式输出和工具事件期间，已结束的行保留原对象。
- 按需加载 Markdown、代码语法、Mermaid 和 KaTeX。
- Streamdown 分块缓存：回复流式输出期间，已结束的 Markdown 块不再重新渲染；传给 `Streamdown` 的每个选项在各次渲染间保持同一对象。
- 收窄流式订阅：App 读取不含流式消息的会话外壳（`store/session-shell.ts`），所以增量只让 `ActiveTranscript` 和转录区渲染（#25、#301）。
- 匀速显示：流式文本块每个动画帧最多渲染一次，并匀速推进（`lib/stream-reveal.ts`，ADR-036）。
- 首屏只读 JSONL，不启动完整上下文。
- 会话摘要缓存。
- 搜索读取有上限。
- 工具输出按需渲染。

修改这些路径时，先看[测试](testing.zh.md)中的验证记录和预算。

## 相关文档

- [本地开发](./development.zh.md)
- [功能实现](./features.zh.md)
- [测试](./testing.zh.md)
- [决策记录](./decisions.zh.md)
- [常见陷阱](./pitfalls.zh.md)
