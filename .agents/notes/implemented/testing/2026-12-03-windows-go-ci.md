# Agent Note: Windows Go CI 门禁与构建诊断

Status: implemented

## Problem

旧的 `windows-auth` 只运行认证相关测试。扩大到整个 Go 模块后，CI 既要说明跳过了哪些测试，也要保留使测试无法运行的编译或链接错误。Go 的构建事件使用 `ImportPath`，不带测试事件的 `Package` 字段。

## Decision

`windows-go` 在 Windows 上运行整个 Go 模块的竞态测试，检查跳过项与清单双向一致。报告器按 `ImportPath` 汇集 `build-output`，用 `build-fail` 或测试事件的 `FailedBuild` 识别失败的构建。多个包因同一个构建失败而无法执行时，构建诊断只打印一次。已有的跳过检查判定不变。

## Alternatives considered

**只运行认证专项。** 无法发现其他包的 Windows 路径、进程和文件系统问题。

**把完整的 Go JSON 输出打印到日志。** 会打印通过测试的输出，淹没失败诊断。

## Consequences

必需检查从 `windows-auth` 迁到 GitHub Actions 的 `windows-go`，保留严格模式和其他检查。`windows-go` 不验证 Windows/Linux 安装包或桌面运行。
