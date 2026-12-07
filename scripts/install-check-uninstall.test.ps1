$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. "$PSScriptRoot/install-check-uninstall.ps1"

# Only fixture functions can observe processes and cleanup paths in this test.
function Start-Process($FilePath, $ArgumentList, [switch]$PassThru) {
  if ($FilePath -ne 'fixture/Uninstall.exe' -or $ArgumentList -cne '/S' -or -not $PassThru) {
    throw 'expected the installed launcher with /S and -PassThru'
  }
  [pscustomobject]@{ Id = 42; StartTime = $started.AddTicks(7); ExitTime = $exited; Status = $fixture.Status; State = $fixture } |
    Add-Member -MemberType ScriptProperty -Name Handle -Value { $this.State.HandleRead = $true; 1 } -PassThru |
    Add-Member -MemberType ScriptMethod -Name WaitForExit -Value {
      if (-not $this.State.HandleRead) { throw 'launcher was not held open' }
      $this.State.Waited = $true
    } -PassThru |
    Add-Member -MemberType ScriptProperty -Name ExitCode -Value {
      if (-not $this.State.Waited) { throw 'launcher has not exited' }
      $this.Status
    } -PassThru |
    Add-Member -MemberType ScriptMethod -Name Dispose -Value { $this.State.Disposed = $true } -PassThru
}
function Get-Process { throw 'must not open a process by PID' }
function Wait-Process { throw 'must not wait on an opened child process' }
function Start-NsisWaitClock { $fixture.Clock }
function Get-CimInstance($ClassName, $Filter, $Property, $OperationTimeoutSec) {
  if (-not $fixture.Waited -or $fixture.Disposed -or $ClassName -ne 'Win32_Process' -or
      $Filter -ne "ParentProcessId=42 AND Name='Un.exe'" -or $OperationTimeoutSec -notin 1..120) {
    throw 'expected a bounded NSIS child snapshot after launcher exit'
  }
  $remainingMs = $fixture.BudgetMs - $fixture.Clock.Elapsed.TotalMilliseconds
  if ($remainingMs -le 0 -or $OperationTimeoutSec -ne [Math]::Ceiling($remainingMs / 1000)) {
    throw 'CIM query exceeded its remaining budget'
  }
  $fixture.Queries++
  if (-not $fixture.Snapshots.ContainsKey($fixture.Queries)) { throw 'wait outlasted the expected child' }
  if ($fixture.QueryElapsedMs.ContainsKey($fixture.Queries)) {
    $fixture.Clock.Elapsed.TotalMilliseconds = $fixture.QueryElapsedMs[$fixture.Queries]
  }
  $fixture.Snapshots[$fixture.Queries]
}
function Start-Sleep($Milliseconds) {
  if ($Milliseconds -le 0 -or $Milliseconds -gt 100) { throw 'invalid poll interval' }
  $fixture.Polls++
  $fixture.Clock.Elapsed.TotalMilliseconds += $Milliseconds
}
function Test-Path($LiteralPath) {
  if (-not $fixture.Disposed -or $fixture.Queries -ne $fixture.Snapshots.Count) {
    throw 'cleanup checked before the child wait finished'
  }
  $fixture.Checked += $LiteralPath
  $LiteralPath -eq $fixture.Leftover
}
function Get-ChildItem($LiteralPath, [switch]$Recurse, [switch]$Force) {
  if ($LiteralPath -ne 'fixture/dir' -or -not $Recurse -or -not $Force) { throw 'expected recursive leftover listing' }
  [pscustomobject]@{ FullName = 'fixture/dir/leftover' }
}

function New-ProcessRow($Name, $ProcessId, $ParentProcessId, $CreationDate) {
  [pscustomobject]@{ Name = $Name; ProcessId = $ProcessId; ParentProcessId = $ParentProcessId; CreationDate = $CreationDate }
}

function Test-UninstallCase($Snapshots, $Polls = 0, $Status = 0, $ChildTimeoutMs = 120000, $QueryElapsedMs = @{}, $Leftover = '', $ExpectedError = '') {
  $fixture = @{ Snapshots = $Snapshots; Status = $Status; Leftover = $Leftover; HandleRead = $false;
    Waited = $false; Disposed = $false; Queries = 0; Polls = 0; Checked = @(); BudgetMs = $ChildTimeoutMs;
    Clock = @{ Elapsed = @{ TotalMilliseconds = 0 } }; QueryElapsedMs = $QueryElapsedMs }
  $message = ''
  try {
    Invoke-NsisUninstallCheck 'fixture/Uninstall.exe' 'fixture/key' 'fixture/shortcut' 'fixture/dir' $ChildTimeoutMs
  } catch {
    $message = $_.Exception.Message
  }
  if ($message -notlike $ExpectedError) { throw "expected '$ExpectedError', got '$message'" }
  if (-not $fixture.Disposed -or $fixture.Queries -ne $Snapshots.Count -or $fixture.Polls -ne $Polls) {
    throw "unexpected wait lifecycle: $($fixture.Queries) queries, $($fixture.Polls) polls, disposed=$($fixture.Disposed)"
  }
  if (-not $ExpectedError -and ($fixture.Checked -join ',') -ne 'fixture/key,fixture/shortcut,fixture/dir') {
    throw 'cleanup must check the key, shortcut, and directory'
  }
  if ($ExpectedError -and -not $Leftover -and $fixture.Checked.Count) { throw 'cleanup ran after launcher or wait failure' }
}

$started = [datetime]'2026-01-01T12:00:00Z'
$exited = $started.AddSeconds(2)
$other = @(
  New-ProcessRow 'csrss.exe' 10 42 $started.AddSeconds(1)
  New-ProcessRow 'wininit.exe' 11 42 $started.AddDays(-1)
  New-ProcessRow 'Un.exe' 12 42 $started.AddTicks(-10)
  New-ProcessRow 'Un.exe' 13 42 $exited.AddTicks(10)
  New-ProcessRow 'Un.exe' 14 43 $started.AddSeconds(1)
)
$unreadable = New-ProcessRow 'Un.exe' 15 42 $null
$boundary = New-ProcessRow 'Un.exe' 16 42 $started
$child = New-ProcessRow 'Un.exe' 99 42 $started.AddMilliseconds(100)
$recycled = New-ProcessRow 'Un.exe' 99 42 $started.AddMilliseconds(200)
Test-UninstallCase @{ 1 = $other }
Test-UninstallCase @{ 1 = @($boundary); 2 = @() } -Polls 1
Test-UninstallCase @{ 1 = @($unreadable) } -ExpectedError 'install-check: cannot identify NSIS Un.exe PID 15: unreadable CreationDate'
Test-UninstallCase @{ 1 = $other + $child; 2 = $other + $child; 3 = $other + $recycled } -Polls 2
Test-UninstallCase @{ 1 = @($child) } -ChildTimeoutMs 1500 -QueryElapsedMs @{ 1 = 1500 } -ExpectedError 'install-check: timed out waiting for NSIS Un.exe: 99@*'
# The second query starts with 800 ms left and may return 900 ms later within its one-second CIM timeout.
Test-UninstallCase @{ 1 = @($child); 2 = @() } -Polls 1 -ChildTimeoutMs 1500 -QueryElapsedMs @{ 1 = 600; 2 = 1600 } -ExpectedError 'install-check: timed out waiting for NSIS Un.exe: 99@*'
Test-UninstallCase @{} -Status 7 -ExpectedError 'install-check: Uninstall.exe exited with 7'
Test-UninstallCase @{ 1 = @() } -Leftover 'fixture/key' -ExpectedError 'install-check: fixture/key is left after uninstall'
Test-UninstallCase @{ 1 = @() } -Leftover 'fixture/shortcut' -ExpectedError 'install-check: fixture/shortcut is left after uninstall'
Test-UninstallCase @{ 1 = @() } -Leftover 'fixture/dir' -ExpectedError 'install-check: fixture/dir is left after uninstall, with: fixture/dir/leftover'
Write-Host 'install-check-uninstall: all fixture cases passed'
