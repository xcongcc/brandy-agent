# Installs a staged NSIS installer silently, checks what it installed, and
# uninstalls it again. It runs on a fresh Windows runner and never launches
# the app.
#
#   scripts/install-check.ps1 -Packages <staged packages directory> -Version <version> -Arch amd64|arm64
#
# Checks: the per-user install into a chosen folder succeeds; the folder holds
# the update archive's files, byte for byte, plus Uninstall.exe; the
# executable's version resource; the Settings > Apps entry and the Start
# menu shortcut, and no desktop shortcut after a silent install; the
# uninstaller, run as Settings > Apps runs it, removes the entry, the
# shortcut, and the whole folder.
param(
  [Parameter(Mandatory)][string]$Packages,
  [Parameter(Mandatory)][string]$Version,
  [Parameter(Mandatory)][ValidateSet('amd64', 'arm64')][string]$Arch
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Fail([string]$Message) {
  throw "install-check: $Message"
}

# "<path> <sha256>" for every file under $Root, sorted by path.
function Get-Listing([string]$Root, [string[]]$Except = @()) {
  $prefix = (Resolve-Path -LiteralPath $Root).Path.TrimEnd('\') + '\'
  Get-ChildItem -LiteralPath $Root -Recurse -File -Force | ForEach-Object {
    $relative = $_.FullName.Substring($prefix.Length).Replace('\', '/')
    if ($Except -notcontains $relative) {
      '{0} {1}' -f $relative, (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    }
  } | Sort-Object
}

$Packages = (Resolve-Path -LiteralPath $Packages).Path
$setup = Join-Path $Packages "brandy-agent-setup-$Version-$Arch.exe"
$archive = Join-Path $Packages "brandy-agent-$Version-windows-$Arch.tar.gz"
foreach ($file in $setup, $archive) {
  if (-not (Test-Path -LiteralPath $file)) { Fail "missing $file" }
}

$work = Join-Path $env:RUNNER_TEMP 'brandy-install-check'
$unpacked = Join-Path $work 'archive'
New-Item -ItemType Directory -Path $unpacked -Force | Out-Null
# Windows' own bsdtar: Git's GNU tar would read "D:\..." as a remote host.
& "$env:SystemRoot\System32\tar.exe" -xzf $archive -C $unpacked
if ($LASTEXITCODE -ne 0) { Fail "cannot unpack $archive" }
$expected = @(Get-Listing $unpacked)

# A folder with a space: NSIS takes everything after /D= as the path, so it
# must be the last argument and unquoted.
$dir = Join-Path $env:RUNNER_TEMP 'brandy install'
$started = Get-Date
$install = Start-Process -FilePath $setup -ArgumentList "/S /D=$dir" -Wait -PassThru
if ($install.ExitCode -ne 0) { Fail "setup exited with $($install.ExitCode)" }
Write-Host ("install-check: installed in {0:N0}s" -f ((Get-Date) - $started).TotalSeconds)

$uninstaller = Join-Path $dir 'Uninstall.exe'
if (-not (Test-Path -LiteralPath $uninstaller)) { Fail "missing $uninstaller" }
$installed = @(Get-Listing $dir -Except 'Uninstall.exe')
$difference = Compare-Object $expected $installed
if ($difference) {
  $difference | Format-Table -AutoSize | Out-String | Write-Host
  Fail "$dir differs from $archive (<= archive only, => installed only)"
}

$exe = Join-Path $dir 'brandy-agent.exe'
$info = (Get-Item -LiteralPath $exe).VersionInfo
$numeric = '{0}.{1}.{2}.{3}' -f $info.FileMajorPart, $info.FileMinorPart, $info.FileBuildPart, $info.FilePrivatePart
$core = ($Version -split '-', 2)[0]
if ($info.ProductVersion -ne $Version -or $info.FileVersion -ne $Version -or $numeric -ne "$core.0") {
  Fail "version resource: ProductVersion $($info.ProductVersion), FileVersion $($info.FileVersion), numeric $numeric; expected $Version and $core.0"
}

$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\org.brandy-agent.desktop'
$entry = Get-ItemProperty -LiteralPath $key
$want = [ordered]@{
  DisplayName     = 'brandy'
  DisplayVersion  = $Version
  InstallLocation = $dir
  UninstallString = "`"$uninstaller`""
}
foreach ($name in $want.Keys) {
  if ($entry.$name -ne $want[$name]) { Fail "$key $name is '$($entry.$name)', expected '$($want[$name])'" }
}

$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'brandy.lnk'
if (-not (Test-Path -LiteralPath $shortcut)) { Fail "missing $shortcut" }
$target = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut).TargetPath
if ($target -ne $exe) { Fail "$shortcut points at '$target', expected '$exe'" }
$desktopShortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'brandy.lnk'
if (Test-Path -LiteralPath $desktopShortcut) { Fail "a silent install created $desktopShortcut" }

# Uninstall as Settings > Apps does: UninstallString with /S. NSIS copies the
# uninstaller to %TEMP%, starts the copy with _?=<folder> so that it can
# delete the folder and Uninstall.exe with it, and exits at once. Wait for the
# copy too, then nothing of the install may be left.
$uninstall = Start-Process -FilePath $uninstaller -ArgumentList '/S' -PassThru
# Holding the handle keeps ExitCode readable after the process exits.
$null = $uninstall.Handle
$uninstall.WaitForExit()
if ($uninstall.ExitCode -ne 0) { Fail "Uninstall.exe exited with $($uninstall.ExitCode)" }
$children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($uninstall.Id)")
Write-Host "install-check: Uninstall.exe started: $(($children | ForEach-Object { "$($_.Name) $($_.ProcessId)" }) -join ', ')"
foreach ($child in $children) {
  $process = Get-Process -Id $child.ProcessId -ErrorAction SilentlyContinue
  if ($process) { $process | Wait-Process -Timeout 120 }
}
if (Test-Path -LiteralPath $key) { Fail "$key is left after uninstall" }
if (Test-Path -LiteralPath $shortcut) { Fail "$shortcut is left after uninstall" }
if (Test-Path -LiteralPath $dir) {
  $left = @(Get-ChildItem -LiteralPath $dir -Recurse -Force | ForEach-Object FullName)
  Fail "$dir is left after uninstall, with: $($left -join ', ')"
}
Remove-Item -LiteralPath $work -Recurse -Force
Write-Host "install-check: windows $Arch installed, checked, and uninstalled"
