# Agent Note: 权限模式按会话保存，开关与模式分离

Status: implemented

## Problem

#50 要求在默认权限、自动授权、完全权限之间选择，并显示当前生效的模式。原实现只有一个全局策略（Smart / Ask all / Allow all），只在启动 pi 进程时以 `BRANDY_AGENT_GUARD` 传入，且把 Allow all 编码为开关关闭（`off`），运行中的会话无法切换，界面也看不到当前模式。

## Decision

本次（PR1）实现默认权限和完全权限；自动授权和 AI 判断留给 PR2。

- 开关与模式分离。`BRANDY_AGENT_GUARD=on|off` 只表示内置审批是否启用，由「使用 brandy 审批」和防护检测决定（`app.GuardGate`），在进程启动时确定。模式（`smart` 即默认权限，`allow` 即完全权限）属于会话，完全权限不再关闭开关。
- 模式保存在会话文件中，作为 `brandy-agent-permissions` 自定义条目。`session_start` 从 `getEntries()`（不是 `getBranch()`）取最后一条，因此会话树导航不改变模式。没有条目时使用 `BRANDY_AGENT_PERMISSION_MODE`：新会话是用户在空白输入框上选的模式或设置中的默认值，恢复的会话是打开时的默认值。
- 没有条目的会话在第一次 `before_agent_start` 时追加条目，打开会话不写文件，不会改变会话列表按 mtime 的排序。
- `/brandy-agent-permissions <mode>` 不调用 `waitForIdle`：pi 的 RPC 会立即执行扩展命令，运行中切换对下一次工具调用生效。已打开的审批对话框保留原问题。无效值或开关关闭时只重新发布状态，不追加条目。
- 分叉和克隆在同一个 pi 进程中替换扩展实例。桥接把最近的会话文件和模式记在 `Symbol.for("brandy-agent.permission-mode")` 全局变量上，`reason: "fork"` 且 `previousSessionFile` 匹配时把该模式写入新会话。从第一条用户消息分叉时新会话没有复制任何条目，只能靠这个全局变量；真实 pi 集成测试在去掉这段逻辑后失败。
- 设置中的默认值只影响之后启动的会话；设置里的按钮只发送 `policy`，复选框只发送开关字段。每次把会话切换到完全权限、或把它设为默认值，都弹出风险确认。
- 删除 Ask all。`merge` 本来就把未知策略重置为默认值，因此保存的 `ask` 按 `smart` 读取，不需要迁移代码，也不提升设置的 `Version`。
- 权限按钮只在完全权限时显示文字（输入框级别 0 和 1），默认权限和审批关闭时只显示盾牌，名称放在 `aria-label` 和提示框中。因此隐藏发送提示的阈值随模式不同：WebKit 界面字号 11 时完全权限为 784 px，其他状态为 711 px（Chrome 为 706 px 和 636 px）；只显示图标的阈值统一为 580 px（Chrome 为 513 px），按完全权限测量。

## Alternatives considered

**桥接在每次工具调用时重新读取 `settings.json`。** 全局策略会同时改变所有打开的会话；产品决定要求修改默认值不影响已有会话，因此放弃。

**打开会话时立即写入模式条目。** 会修改会话文件的 mtime，打乱会话列表的排序。

## Consequences

- 开关仍只在启动时生效：修改「使用 brandy 审批」后，已打开的会话需要关闭再打开。是否改为实时生效由 #24 决定。
- 会话正在启动时，按钮显示新对话请求的模式（临时会话上的 `requestedMode`），没有请求时显示默认值；会话报告自己保存的模式后以报告为准。
- 会话列表不显示模式。若以后要显示，模式条目会在会话中途追加，必须用尾部反向扫描读取（同 #59 的 `session_info`），不能只读 4 MiB 前缀。
