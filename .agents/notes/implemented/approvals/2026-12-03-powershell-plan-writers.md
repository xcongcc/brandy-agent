# Agent Note: 计划模式拦截 PowerShell 与 Windows 写入程序

Status: implemented

## Problem

#119：计划模式只按 POSIX 命令名建模写入。PowerShell 的 `Set-Content`、`Remove-Item`、`New-Item`、`Copy-Item`、`Set-ItemProperty`、`Export-Csv`、`iwr -OutFile`、`Start-Process`、`[IO.File]::WriteAllText` 及其别名（`ni`、`del`、`ri`、`sc`、`copy`、`move`）在计划模式下都能运行；`$null = New-Item d` 把命令单词藏在赋值之后。另一方面，计划模式拦截一切输出重定向，`ls 2>/dev/null`、`Get-Item x 2>$null` 这类不写文件的常用写法也被拦截；PowerShell 中的 `Write-Host "rm x"` 也因为引号内的文字被重新读取而被拦截，而 bash 的 `echo "rm x"` 在 #111 之后已经放行。

## Decision

- **按动词判断 cmdlet。** `Verb-Noun` 的动词属于只读集合（`READ_VERBS`：`get`、`select`、`test`、`format`、`out`、`write`、`invoke` 等）时运行；属于其他批准动词（`WRITE_VERBS`，含 `open`）时拦截，除非带不加引号的 `-WhatIf`/`-wi`（精确匹配；`-WhatIf:$false`、`-Wh`、`'-WhatIf'`、`-Confirm` 都拦截）。非批准动词（`Sort-Object`、`clang-format`）按程序读取。
- **例外行 `CMDLETS`。** 只改会话的写动词 cmdlet 放行（`Set-Location`、`Set-StrictMode`、`Start-Sleep`、`Start-Job`、`Remove-Variable` 等）；`New-Object` 只在类型是 `IO.StreamWriter`/`FileStream`/`BinaryWriter` 时拦截；`Add-Type -OutputAssembly`、`Trace-Command -FilePath`、`Invoke-WebRequest`/`Invoke-RestMethod -OutFile` 按输出参数拦截；`Out-File`、`Format-Volume`、`Invoke-Item` 按 `SHOULD_PROCESS` 判断；`Tee-Object`、`Import-Certificate`、`Import-PfxCertificate`、`Write-EventLog` 一律拦截；`ForEach-Object`（`%`、`foreach`）带 `Delete`、`MoveTo`、`CopyTo`、`Create`、`CreateSubdirectory`、`Replace`、`Encrypt`、`Decrypt` 成员名时拦截。
- **别名 `CMDLET_ALIASES`。** 只收写入类 cmdlet 的别名（以及 `ForEach-Object` 的），只在单独的名称上生效：带路径或 `.exe`/`.com`/`.cmd`/`.bat` 后缀的是程序（`sc.exe query x` 运行）。模块限定名 `Microsoft.PowerShell.Management\Remove-Item` 折叠后仍是 cmdlet 名。
- **并集。** PowerShell 中同一个名称既读 cmdlet 行，也读程序行（`WRITERS`、`WINDOWS_WRITERS`、`FILE_COMMANDS`、git），任一种读法写入就拦截（`programWrites`）。所以 `curl -o f`、`rm -WhatIf f` 与 main 一样拦截。
- **参数语法。** `WrapperSpec.colon`：`-Name:value`；`CMDLET_PARAMS` 单短横、不分大小写、接受唯一前缀。PowerShell 中带引号的单词、分组和替换一律是值，`cmdletWrites` 给它们加 `\0` 前缀，读不成参数。
- **.NET 静态调用。** 按命令单词读取（跳过 `[void]` 这类前置类型转换）：`[IO.File]`/`[IO.Directory]`/`[IO.FileInfo]`/`[IO.DirectoryInfo]` 中只读成员（`Exists`、`ReadAll*`、`ReadLines`、`OpenRead`、`OpenText`、`Get*`、`Enumerate*`）以外的成员、`[IO.Compression.ZipFile]` 中 `OpenRead` 以外的成员、`IO.StreamWriter`/`FileStream`/`BinaryWriter` 的任何成员都拦截。
- **`cmd` 内置命令。** `cmd` 方言中 `del`、`erase`、`copy`、`move`、`ren`、`rename`、`md`、`mkdir`、`rd`、`rmdir`、`mklink` 拦截，只带 `/?` 时除外；`cmd /c del f` 从 PowerShell 和 bash 都拦截。
- **Windows 程序（协调者决定 3，R1 修订）。** `WINDOWS_WRITERS` 是只读允许表，`writeSpec` 在 `WRITERS` 之后读取，所有 shell 都适用：`reg`（`query`）、`icacls`（只带 `/t /c /l /q /?`）、`cipher`（无参数、`/c`）、`bcdedit`（`/enum /v /?`）、`schtasks`（`/query`）、`sc`（`query`、`qc`、`queryex` 等）、`fsutil`（`fsinfo`、查询形式）、`robocopy`（`/l` 加显示选项）、`xcopy`（`/l`）、`attrib`（无 `+x`/`-x`）、`setx`/`takeown`/`mklink`/`format`/`msiexec`（无参数或 `/?`）、`diskpart`（`/?`）、`winget`/`choco`/`scoop`（列出、搜索、查看）、`certutil`（`-hashfile -dump -verify -store`）。不另开 issue。
- **只属于计划模式的解析。** `Analysis.plan` 只由 `isMutatingShell` 设置（`analyzeShell(…, plan = true)`）。PowerShell 的 `{…}` 和 `(…)` 在计划模式中是所在命令的一个参数单词，其中的命令像替换一样读取，所以 `Trace-Command -Expression { … } -FilePath f`、`iwr u -Headers @{a = 1} -OutFile f` 不会丢掉后面的写入参数；`walk` 从赋值之后开始（`assignedFrom`，`$a = $b = …` 递归），`gluedWrites` 读取 `$x=New-Item d`。默认权限的解析不变。
- **纯文字（协调者决定 1，R2）。** 计划模式中，`PS_TEXT_COMMANDS`（`echo`、`write`、`Write-Host`、`Write-Output`、`Write-Verbose` 等 `Write-*`、`throw`）作为唯一命令单词、位于管道最后一段、没有重定向、并且是单独名称（不是 `/bin/echo`、`./echo`、`echo.exe`）时，参数是文字，不重新读取（`psTextWords`）；整条输入是这样一条字面命令时，`psEvidence` 给出覆盖全部参数的 message 证据，与 bash 的 `echo` 相同。默认权限的 `explain` 只对 bash 取证据，所以 `Write-Host "sudo ls"` 在默认权限下仍是 `destructive:privilege` 并带 `privilege` 底线。
- **空设备（协调者决定 2）。** `Cmd.fileWrites` 是目标不是空设备的输出重定向，只有 `mutating` 读它；底线仍读 `Cmd.writes`，`isMutatingBash` 不变。`nullSink`：POSIX 中没有展开的 `/dev/null`（`"/dev/null"` 也算）；PowerShell 中不加引号的 `$null`；Windows 上 PowerShell 和 `cmd` 中不加引号的 `NUL`。`planWrites` 的 `redirect` 命中按 `sinkText` 去掉目标是空设备的部分，因为 PowerShell 的 `2>$null`、`*>$null` 在解析器中是一个单词。`'$null'` 是文件名；`"$null"` 展开为空路径，PowerShell 的实际行为未确认，所以拦截（R2：记为无害的误拦截）。Git Bash 中的 `> nul` 也拦截。
- 版本号 16 → 17。

## Alternatives considered

**逐个列出 cmdlet。** 漏掉模块 cmdlet（`Install-Module`、`Set-Acl`、`Remove-ADUser`）；动词表是 cmdlet 版的只读允许表，与 #118 的 npm 允许表同理。

**把别名放进所有方言的 `WRITERS`。** `ri`、`ac`、`sc` 在 Linux 上是真实程序，bash 中的 `ri Array` 会被拦截。

**在 `walk` 中跳过 PowerShell 赋值。** 会改变默认权限（`$x = sudo ls` 多出提权询问），而 #119 要求默认权限和底线不变。

**按 `Cmd.term` 豁免普通命令引号参数中的 cmdlet，并扫描 `iex` 等求值命令（v1）。** R1 改为与 bash 相同的纯文字机制：`Write-Host "rm x"` 与 `Write-Host "Remove-Item x"` 表现一致，而 `Select-String -Pattern 'Copy files'` 这类带引号的模式仍重新读取（误拦截，失败即安全）。

## Consequences

- 已接受的误拦截：只改会话但动词是写动词、又不在例外行中的 cmdlet（`Set-Clipboard`、`New-PSDrive`、`Connect-*`）；首段是写动词的连字符程序（`start-ssh-agent`）；字符串上的 `% Replace`；`Select-String -Pattern 'Copy files'`；按允许表读取的 Windows 程序的其他只读形式（`sc.exe qfailure`、`icacls /verify`）；`"$null"`；赋值给变量的字符串被当作命令读取（`$x = "Remove-Item f"`）。
- 仍会运行（文档「计划模式的边界」和 ADR-026 列出）：实例方法（`(Get-Item f).Delete()`）、`Add-Type` 的 C# 代码、COM 对象、`Invoke-CimMethod`/`Invoke-WmiMethod`、`& $cmd`、运行时拼出的 `Invoke-Expression` 字符串，以及按路径运行的脚本（`.\build.ps1`）。
- 文字证据只在单条字面命令上成立：`Write-Host "x; sudo reboot"; Get-Date` 拦截，与 bash 相同。
- 别名表是 Windows PowerShell 5.1 与 PowerShell 7 的并集，7 中已删除的别名（`sc`、`curl`、`wget`、`ac`）只会多拦截。
- `bun scripts/policy-diff.ts` 对 main 的 `bridge.ts` 是 0 处变化，对对照文件是 0 处丢失代码，对照文件保留（P-081）。计划模式相对 main 只在两类输入上放宽：重定向到空设备，和 PowerShell 的纯文字。
