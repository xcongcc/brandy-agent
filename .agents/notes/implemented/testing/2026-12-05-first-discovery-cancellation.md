# Agent Note: 首次发现的启动取消测试不依赖 pi 子进程

Status: implemented

## Problem

首次发现测试验证会话启动能否在等待解析结果时取消。`pi --version` 和 RPC 启动各有自己的期限；无关的子进程超时也会让这个测试失败。见 [#171](https://github.com/xcongcc/brandy-agent/issues/171)。

## Decision

测试通过 `PiResolver.discover` 注入受门闩控制的兼容结果。调用方上下文起初未取消。测试在解析器求值 `Done()` 后发出取消；这个信号定位到等待边界，不要求 goroutine 已经停驻。发现结果仍未释放时，`Start` 必须返回取消错误，且不启动 pi。释放结果后，新的 `Resolve` 调用必须返回预设的路径和版本，以验证一次取消不会影响解析器继续应用发现结果。

## Alternatives considered

**在测试里运行真实的版本探测，或延长探测期限。** 版本探测不是这个测试的验证目标。延长期限也不能确定超时发生在哪个阶段。

**解析就绪后再次调用 `Start`。** RPC 子进程即使在解析成功后也可能耗尽启动期限。`TestSwitchingPiRefusesWithoutFallback` 和 `internal/agent` 的生命周期测试已覆盖 RPC 启动。

**传入已经取消的上下文。** 启动可以在进入解析等待前直接返回，无法验证等待期间收到的取消。

## Consequences

这个用例不验证真实版本探测、RPC 启动，也不验证另一个未取消的启动调用能否从等待中继续。真实探测用例、RPC 用例和生产期限保持不变；版本探测的间歇性超时仍由 [#171](https://github.com/xcongcc/brandy-agent/issues/171) 跟踪。
