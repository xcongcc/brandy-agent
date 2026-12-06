# Agent Note: 输入法组字期间的 Esc

Status: implemented

## Problem

运行中的会话使用 Esc 停止运行。输入法也使用 Esc 取消组字（#139）；全局快捷键不能把输入法的操作误判为停止请求。

## Decision

全局 Esc 停止处理复用 `isImeEnter` 的组字键盘事件判定。`isComposing` 为真或键码为 229 时，不调用停止操作，也不取消事件默认行为。普通 Esc 的停止行为及对话框、查找栏和审批交互的既有保护保持不变。

## Alternatives considered

**仅判断 `isComposing`。** WebKit 可能在键盘事件之前结束组字，导致该标志为假；已有的键码 229 兼容判定同样适用于此处。

## Consequences

合成键盘事件回归测试分别覆盖两种组字标记，并验证随后普通 Esc 仍能停止运行。原生窗口中的真实输入法事件序列仍需人工验证。
