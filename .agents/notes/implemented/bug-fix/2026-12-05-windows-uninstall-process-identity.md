# Agent Note: 按进程身份等待 Windows 卸载

Status: implemented

## Problem

[#184 的 CI 运行](https://github.com/xcongcc/brandy-agent/actions/runs/47463084539)中，Windows ARM64 安装成功。按启动器的数字 PID 查找子进程却匹配到较早启动的 `csrss.exe` 和 `wininit.exe`，等待时被拒绝访问。原样重跑通过。`Win32_Process` 保留数字父进程 ID，父进程退出后该数字可以被复用。

## Decision

安装检查仍运行 `Uninstall.exe /S`，保留启动器句柄并验证退出码。只跟踪父进程 ID 匹配、创建时间位于启动器存续期间的 `Un.exe`。轮询用 PID 和创建时间共同识别初次匹配的实例。匹配进程的创建时间无法读取，或等待超时，检查均失败。CIM 查询以整秒设置超时；超过等待期限才返回的空结果也不能通过检查。

## Alternatives considered

**按 PID 打开并等待进程。** 即便先筛选进程名，查询与打开之间也可能发生 PID 复用。

**直接传入 `_?=`。** 这会绕过 NSIS 启动临时副本的流程，不能验证「设置 > 应用」使用的卸载路径。

## Consequences

无需打开子进程句柄。若临时进程在首次查询前已退出，仍须通过卸载条目、开始菜单快捷方式和整个安装目录的清理检查。模拟用例验证进程筛选、轮询、超时、启动器失败和残留检查；实际安装和卸载仍由 Windows amd64 和 arm64 任务验证。
