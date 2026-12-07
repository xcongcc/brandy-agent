function Fail([string]$Message) {
  throw "install-check: $Message"
}

function Get-NsisChildIdentities([int]$ParentId, [datetime]$Started, [datetime]$Exited, [int]$QueryTimeoutSec) {
  $filter = "ParentProcessId=$ParentId AND Name='Un.exe'"
  Get-CimInstance Win32_Process -Filter $filter -Property Name, ProcessId, ParentProcessId, CreationDate -OperationTimeoutSec $QueryTimeoutSec | ForEach-Object {
    if ($_.Name -eq 'Un.exe' -and $_.ParentProcessId -eq $ParentId) {
      if ($_.CreationDate -isnot [datetime]) { Fail "cannot identify NSIS Un.exe PID $($_.ProcessId): unreadable CreationDate" }
      $created = $_.CreationDate.ToUniversalTime()
      # Win32_Process retains the numeric parent ID even after that PID is reused.
      if ($created -ge $Started -and $created -le $Exited) {
        '{0}@{1:o}' -f $_.ProcessId, $created
      }
    }
  }
}

function Start-NsisWaitClock {
  [Diagnostics.Stopwatch]::StartNew()
}

function Invoke-NsisUninstallCheck([string]$Uninstaller, [string]$Key, [string]$Shortcut, [string]$Dir, [int]$ChildTimeoutMs = 120000) {
  # Run as Settings > Apps does. NSIS starts a temporary Un.exe so it can
  # remove the original Uninstall.exe and its folder.
  $uninstall = Start-Process -FilePath $Uninstaller -ArgumentList '/S' -PassThru
  try {
    # Keep the launcher handle open for its exit code and lifetime timestamps.
    $null = $uninstall.Handle
    $started = $uninstall.StartTime.ToUniversalTime()
    # CIM CreationDate has microsecond precision; .NET timestamps use 100 ns ticks.
    $started = $started.AddTicks(-($started.Ticks % 10))
    $uninstall.WaitForExit()
    if ($uninstall.ExitCode -ne 0) { Fail "Uninstall.exe exited with $($uninstall.ExitCode)" }
    $exited = $uninstall.ExitTime.ToUniversalTime()

    $clock = Start-NsisWaitClock
    $pending = $null
    while (($remainingMs = $ChildTimeoutMs - $clock.Elapsed.TotalMilliseconds) -gt 0) {
      $queryTimeoutSec = [int][Math]::Ceiling($remainingMs / 1000)
      $observed = @(Get-NsisChildIdentities $uninstall.Id $started $exited $queryTimeoutSec)
      if ($null -eq $pending) { $pending = $observed }
      # CIM takes whole seconds. An empty snapshot returned late is not success.
      $remainingMs = $ChildTimeoutMs - $clock.Elapsed.TotalMilliseconds
      if ($remainingMs -le 0) { break }
      # Only track identities seen initially. Never reopen a child by PID.
      $pending = @($pending | Where-Object { $_ -in $observed })
      if ($pending.Count -eq 0) { break }
      Start-Sleep -Milliseconds ([int][Math]::Ceiling([Math]::Min(100, $remainingMs)))
    }
    if ($remainingMs -le 0) {
      $detail = if ($pending) { ": $($pending -join ', ')" } else { '' }
      Fail "timed out waiting for NSIS Un.exe$detail"
    }
  } finally {
    $uninstall.Dispose()
  }

  if (Test-Path -LiteralPath $Key) { Fail "$Key is left after uninstall" }
  if (Test-Path -LiteralPath $Shortcut) { Fail "$Shortcut is left after uninstall" }
  if (Test-Path -LiteralPath $Dir) {
    $left = @(Get-ChildItem -LiteralPath $Dir -Recurse -Force | ForEach-Object FullName)
    Fail "$Dir is left after uninstall, with: $($left -join ', ')"
  }
}
