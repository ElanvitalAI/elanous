[CmdletBinding()]
param(
  [string] $Prefix,
  [string] $Source,
  [switch] $Yes, # Already non-interactive; accepted for release updates.
  [switch] $NoModifyPath,
  [switch] $NoBootstrapBun,
  [switch] $Help,
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]] $RemainingArgs
)

# The desktop reads redirected installer output as UTF-8, including account paths on Windows PowerShell 5.1.
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

# Windows counterpart of scripts/install.sh - same layout:
# ASCII only: Windows PowerShell 5.1 reads a BOM-less script in the system ANSI code page, so a UTF-8 'no-entry sign' (E2 9B 94)
# becomes a cp1252 closing quote (0x94) on an English Windows and the parser fails (bare Server 2025, 2026-09-25).
#   $Prefix\versions\<version>[-<commit12>]\  one folder per build (own node_modules) - older builds stay (rollback)
#   $Prefix\current  -> versions\<...>         directory junction; switching builds = re-pointing one junction
#   $Prefix\bin\elanous.cmd -> current\...        the fixed path that goes on PATH
# The default prefix is NOT the state folder (~\.elanous) - installed files and state (auth, logs, worktrees) stay apart.

# A direct 5.1 launch from pwsh can inherit incompatible Core modules.
# Restore the caller's environment even on an early exit from this script.
$installerModulePath = $env:PSModulePath
try {
if ($PSVersionTable.PSEdition -eq 'Desktop') {
  $env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
}

$ErrorActionPreference = 'Stop'

function Show-Usage {
  @'
Usage: powershell -File scripts/install.ps1 [-Prefix PATH] [-Source PATH.tgz|URL] [-Yes] [-NoModifyPath] [-NoBootstrapBun] [-Help]
       powershell -File scripts/install.ps1 [--prefix PATH] [--source PATH.tgz|URL] [--yes] [--no-modify-path] [--no-bootstrap-bun] [--help]

Install elanous into a versioned layout.
  Prefix / --prefix               installation root (default: $ELANOUS_INSTALL_PREFIX or %LOCALAPPDATA%\elanous)
                                  layout: versions\<version>[-<commit12>]\ / current -> versions\... / bin\elanous.cmd
  Source / --source               install a package tarball (local path or http(s) URL; default: $ELANOUS_INSTALL_SOURCE,
                                  else pack the checkout or fetch the verified release when standalone)
  NoModifyPath / --no-modify-path do not append the elanous PATH block to the PowerShell profile
  NoBootstrapBun / --no-bootstrap-bun fail instead of installing bun when missing
  Help / --help                   show this help
'@ | Write-Output
}

$script:installTxCommitted = $false
$script:installTxRolledBack = $false
$script:bunSwap = $null
$script:elanousShimSwap = $null
$script:elnShimSwap = $null
$script:currentLink = $null
$script:previousCurrentTarget = $null
$script:profileModifiedPath = $null
$script:profileContentBefore = $null
$script:userPathModified = $false
$script:previousUserPath = $null
$script:prefixInstallJsonPath = $null
$script:prefixInstallJsonExistedBefore = $false
$script:prefixInstallJsonContentBefore = $null
$script:prefixInstallJsonModified = $false
$script:lastWords = $null
$script:callerCacheDir = $env:BUN_INSTALL_CACHE_DIR
$script:ownedCacheLock = $null

function Write-LockStep([string] $Step, [string] $Status, [string] $Target) {
  [Console]::Out.WriteLine("WIN-LOCK-STEP: $Step $Status $Target")
}

# WIN-ONBOARD-USER-PATH-EXPAND-SZ - the one user-PATH door of this script. Same contract as ensureWinUserPathDir
# (src/platform/win-node-install.ts): read HKCU\Environment Path raw (no %VAR% expansion) with its value kind, add only,
# write back with the same kind (a missing value or key is created as REG_EXPAND_SZ), then WM_SETTINGCHANGE.
# The .NET User-target environment setter would store REG_SZ with every %VAR% already expanded - never use it here.
function Get-ElanousUserPathValue {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
  if ($null -eq $key) { return @{ Exists = $false; Raw = ''; Kind = 'ExpandString' } }
  try {
    # An existing empty value reads as '' (Exists = $true) - distinct from no value ($null).
    $raw = $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames')
    if ($null -eq $raw) {
      if ($key.GetValueNames() -contains 'Path') { throw 'user PATH is not a string value' }
      return @{ Exists = $false; Raw = ''; Kind = 'ExpandString' }
    }
    if ($raw -isnot [string]) { throw 'user PATH is not a string value' }
    return @{ Exists = $true; Raw = $raw; Kind = $key.GetValueKind('Path').ToString() }
  } finally { $key.Dispose() }
}

function ConvertTo-ElanousPathKey([string] $Entry) {
  return $Entry.Trim().Trim('"').Replace('/', '\').TrimEnd('\').ToLowerInvariant()
}

# REG_SZ entries are literal: Windows never expands %VAR% there, so only REG_EXPAND_SZ entries match after expansion.
function Test-ElanousUserPathHas($Value, [string] $Dir) {
  $target = ConvertTo-ElanousPathKey $Dir
  foreach ($entry in ($Value.Raw -split ';')) {
    if (-not $entry.Trim()) { continue }
    if ((ConvertTo-ElanousPathKey $entry) -eq $target) { return $true }
    if ($Value.Kind -eq 'ExpandString' -and $entry.Contains('%') -and (ConvertTo-ElanousPathKey ([Environment]::ExpandEnvironmentVariables($entry))) -eq $target) { return $true }
  }
  return $false
}

function Send-ElanousEnvironmentChange {
  try {
    if (-not ('Elanous.Win32EnvBroadcast' -as [type])) {
      Add-Type -Namespace Elanous -Name Win32EnvBroadcast -MemberDefinition '[DllImport("user32.dll", SetLastError=true, CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);'
    }
    $res = [UIntPtr]::Zero
    [void][Elanous.Win32EnvBroadcast]::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$res)
  } catch { }
}

# $Value = @{ Exists; Raw; Kind } as read by Get-ElanousUserPathValue.
# -Restore (rollback) puts back exactly what was read: no value -> the value is removed; an existing EMPTY value -> an
# empty value of the same kind. Without -Restore an empty write is refused (a lost PATH must never be written).
function Set-ElanousUserPathValue($Value, [switch] $Restore) {
  $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
  try {
    if ($Value.Exists) {
      if (-not $Restore -and [string]::IsNullOrEmpty($Value.Raw)) { throw 'refusing to write an empty user PATH' }
      $kind = if ($Value.Kind -eq 'String') { [Microsoft.Win32.RegistryValueKind]::String } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
      $key.SetValue('Path', $Value.Raw, $kind)
    } else {
      $key.DeleteValue('Path', $false)
    }
  } finally { $key.Dispose() }
  Send-ElanousEnvironmentChange
}

function Invoke-InstallRollback {
  if ($script:installTxCommitted -or $script:installTxRolledBack) { return }
  $needsJunctionRestore = $false
  if ($script:currentLink -and $script:previousCurrentTarget) {
    $currentAfter = Get-JunctionTarget $script:currentLink
    $needsJunctionRestore = ($currentAfter -ne $script:previousCurrentTarget)
  }
  $hasMutation = ($null -ne $script:bunSwap) -or ($null -ne $script:elanousShimSwap) -or ($null -ne $script:elnShimSwap) -or $needsJunctionRestore -or ($null -ne $script:profileModifiedPath) -or $script:userPathModified -or $script:prefixInstallJsonModified
  if (-not $hasMutation) { return }
  $script:installTxRolledBack = $true
  $failedPaths = New-Object 'System.Collections.Generic.List[string]'
  if ($script:prefixInstallJsonModified -and $script:prefixInstallJsonPath) {
    try {
      if ($script:prefixInstallJsonExistedBefore) {
        [IO.File]::WriteAllText($script:prefixInstallJsonPath, $script:prefixInstallJsonContentBefore)
      } else {
        if (Test-Path -LiteralPath $script:prefixInstallJsonPath) {
          Remove-Item -LiteralPath $script:prefixInstallJsonPath -Force -ErrorAction Stop
        }
      }
    } catch {
      $failedPaths.Add($script:prefixInstallJsonPath)
    }
  }
  if ($script:userPathModified) {
    try { Set-ElanousUserPathValue $script:previousUserPath -Restore } catch { $failedPaths.Add('User:PATH') }
  }
  if ($script:profileModifiedPath -and (Test-Path -LiteralPath $script:profileModifiedPath)) {
    try { [IO.File]::WriteAllText($script:profileModifiedPath, $script:profileContentBefore) } catch { $failedPaths.Add($script:profileModifiedPath) }
  }
  if ($needsJunctionRestore) {
    try { Set-Junction $script:currentLink $script:previousCurrentTarget -IsRollback } catch { $failedPaths.Add($script:currentLink) }
  }
  if ($script:elnShimSwap) {
    Restore-ReplacedFile $script:elnShimSwap.path $script:elnShimSwap.aside $script:elnShimSwap.existedBefore
    if ($script:elnShimSwap.aside -and (Test-Path -LiteralPath $script:elnShimSwap.aside)) { $failedPaths.Add([string]$script:elnShimSwap.path) }
  }
  if ($script:elanousShimSwap) {
    Restore-ReplacedFile $script:elanousShimSwap.path $script:elanousShimSwap.aside $script:elanousShimSwap.existedBefore
    if ($script:elanousShimSwap.aside -and (Test-Path -LiteralPath $script:elanousShimSwap.aside)) { $failedPaths.Add([string]$script:elanousShimSwap.path) }
  }
  if ($script:bunSwap) {
    Restore-ReplacedFile $script:bunSwap.path $script:bunSwap.aside $script:bunSwap.existedBefore
    if ($script:bunSwap.aside -and (Test-Path -LiteralPath $script:bunSwap.aside)) { $failedPaths.Add([string]$script:bunSwap.path) }
    if ($env:OS -ne 'Windows_NT') {
      $unixBun = Join-Path (Split-Path -Parent $script:bunSwap.path) 'bun'
      if (Test-Path -LiteralPath $script:bunSwap.path) {
        Copy-Item -LiteralPath $script:bunSwap.path -Destination $unixBun -Force -ErrorAction SilentlyContinue
        try { & chmod +x $unixBun 2>$null } catch { }
      } elseif (-not $script:bunSwap.existedBefore) {
        Remove-Item -LiteralPath $unixBun -Force -ErrorAction SilentlyContinue
      }
    }
  }
  if ($failedPaths.Count -gt 0) {
    foreach ($failedPath in $failedPaths) {
      Write-LockStep 'rollback' 'partial' $failedPath
    }
    return
  }
  $rollbackTarget = if ($Prefix) { $Prefix } else { 'install-prefix' }
  Write-LockStep 'rollback' 'rolled-back' $rollbackTarget
}

function Fail([string] $Message, [int] $Code) {
  Invoke-InstallRollback
  [Console]::Error.WriteLine("ERROR: $Message")
  exit $(if ($Code -ne 0) { $Code } else { 1 })
}

# PowerShell 5.1 parses BOM-less scripts as ANSI. Keep translated messages ASCII in source and decode at runtime.
function Say([string] $English, [string] $Korean) {
  if ($installLang -eq 'ko') { return [regex]::Unescape($Korean) }
  return $English
}

function Get-RequiredCommands([string] $InstallerPath) {
  # A checkout follows install.sh; standalone release installs need bun but not git.
  if (-not $InstallerPath -or -not (Test-Path -LiteralPath $InstallerPath)) { return @('bun') }
  $content = Get-Content -LiteralPath $InstallerPath -Raw
  $match = [regex]::Match($content, 'REQUIRED_COMMANDS=\(([^)]*)\)')
  if (-not $match.Success) { Fail "could not read REQUIRED_COMMANDS from $InstallerPath" 1 }
  return @($match.Groups[1].Value.Trim() -split '\s+' | Where-Object { $_ })
}

# Windows PowerShell 5.1: `Get-Content -Raw` on an empty file yields $null, not '' - a freshly created profile then
# fails on `.Contains`. ReadAllText returns '' for an empty file.
function Read-Text([string] $Path) {
  return [IO.File]::ReadAllText($Path)
}

function Resolve-InstallerUserHome {
  $profileHome = $env:USERPROFILE
  if (-not $profileHome -and $env:LOCALAPPDATA) {
    $profileHome = Split-Path -Parent (Split-Path -Parent $env:LOCALAPPDATA)
  }
  if (-not $profileHome) { $profileHome = $HOME }
  return $profileHome
}

function Resolve-InstallerDataHome {
  $dataHome = $env:LOCALAPPDATA
  if (-not $dataHome) {
    $userHome = Resolve-InstallerUserHome
    if ($userHome) { $dataHome = Join-Path (Join-Path $userHome 'AppData') 'Local' }
  }
  # SYSTEM and other service accounts can have neither USERPROFILE nor LOCALAPPDATA.
  if (-not $dataHome -and $env:ProgramData) { $dataHome = $env:ProgramData }
  return $dataHome
}

function Resolve-InstallerProfilePath {
  if ($env:ELANOUS_POWERSHELL_PROFILE) { return $env:ELANOUS_POWERSHELL_PROFILE }
  if ($PROFILE) { return $PROFILE }
  $profileHome = Resolve-InstallerUserHome
  if (-not $profileHome) { return $null }
  $profileDirectory = Join-Path (Join-Path $profileHome 'Documents') 'WindowsPowerShell'
  return Join-Path $profileDirectory 'Microsoft.PowerShell_profile.ps1'
}

# The profile lives in Documents, which can be a network or shared folder that is offline (a company file share, a VM host
# folder). The PATH block there is only a convenience - the user PATH below is what a new shell reads - so an unreachable
# folder skips the profile and never rolls the install back (WIN-INSTALL-OFFLINE-DOCUMENTS).
function Open-InstallerProfile([string] $Path) {
  try {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Path) -ErrorAction Stop | Out-Null
    if (-not (Test-Path -LiteralPath $Path -ErrorAction Stop)) { New-Item -ItemType File -Path $Path -ErrorAction Stop | Out-Null }
    Read-Text $Path | Out-Null
    return $Path
  } catch {
    [Console]::Out.WriteLine("WARN: PowerShell profile skipped, folder not reachable: $Path ($($_.Exception.Message))")
    return $null
  }
}

# Windows PowerShell 5.1 turns a native command's stderr into a terminating NativeCommandError under
# ErrorActionPreference=Stop - even with 2>$null. A git probe that is allowed to fail must run outside that mode.
function Invoke-Quiet([scriptblock] $Block) {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $output = & $Block 2>$null; return @{ ok = ($LASTEXITCODE -eq 0); out = [string]($output -join "`n") } }
  catch { return @{ ok = $false; out = '' } }
  finally { $ErrorActionPreference = $previous }
}

# WIN-KOREAN-USER-FIRST-SETUP: tar.exe opens files through the ANSI code page, so on an English Windows it cannot open a path
# under a Korean account name. The folder is the working directory (UTF-16) and tar only reads plain-ASCII relative names.
function Read-PackageManifest([string] $Tarball) {
  Push-Location -LiteralPath (Split-Path -Parent $Tarball)
  $name = Split-Path -Leaf $Tarball
  try { return Invoke-Quiet { tar -xzOf $name package/package.json } } finally { Pop-Location }
}

# A junction is removed with rmdir so the target folder's contents are never touched.
function Invoke-DownloadWithRetry([string] $Uri, [string] $Destination) {
  $delaySeconds = 1
  if ($env:ELANOUS_INSTALL_RETRY_DELAY_SECONDS -match '^\d+$') { $delaySeconds = [Math]::Min(10, [int]$env:ELANOUS_INSTALL_RETRY_DELAY_SECONDS) }
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    try {
      Invoke-WebRequest -UseBasicParsing -Uri $Uri -OutFile $Destination
      if (Test-Path -LiteralPath $Destination -PathType Leaf) { return $true }
      throw 'download returned without creating a file'
    } catch {
      Remove-Item -LiteralPath $Destination -Force -ErrorAction SilentlyContinue
      if ($attempt -lt 3) { Start-Sleep -Seconds ($delaySeconds * $attempt) }
    }
  }
  return $false
}

# A standalone 5.1 session can inherit incompatible Utility modules from pwsh.
function Get-InstallerSha256([string] $Path) {
  $stream = [IO.File]::OpenRead($Path)
  try {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
    finally { $sha.Dispose() }
  } finally { $stream.Dispose() }
}

function Test-Sha512Integrity([string] $Path, [string] $Integrity) {
  if ($Integrity -notmatch '^sha512-[A-Za-z0-9+/]+={0,2}$') { return $false }
  $sha512 = [Security.Cryptography.SHA512]::Create()
  $stream = [IO.File]::OpenRead($Path)
  try { $actual = 'sha512-' + [Convert]::ToBase64String($sha512.ComputeHash($stream)) }
  finally { $stream.Dispose(); $sha512.Dispose() }
  return $actual -ceq $Integrity
}

function Set-Junction([string] $Link, [string] $Target, [switch] $IsRollback) {
  $previousTarget = Get-JunctionTarget $Link
  $removedExisting = $false
  if ($env:OS -ne 'Windows_NT') {
    if (Test-Path -LiteralPath $Link) {
      $item = Get-Item -LiteralPath $Link -Force
      if (-not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { Fail "$Link exists and is not a symbolic link - refusing to replace it" 1 }
      Remove-Item -LiteralPath $Link -Force
      $removedExisting = $true
    }
    try {
      if (-not $IsRollback -and $env:ELANOUS_TEST_FAIL_STEP -eq 'junction-create') { throw 'injected junction-create failure' }
      New-Item -ItemType SymbolicLink -Path $Link -Target $Target | Out-Null
    } catch {
      $createError = $_.Exception.Message
      if ($removedExisting -and $previousTarget -and -not (Test-Path -LiteralPath $Link)) {
        try { New-Item -ItemType SymbolicLink -Path $Link -Target $previousTarget | Out-Null } catch { }
      }
      throw $createError
    }
    return
  }
  if (Test-Path -LiteralPath $Link) {
    $item = Get-Item -LiteralPath $Link -Force
    if (-not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { Fail "$Link exists and is not a junction - refusing to replace it" 1 }
    & cmd.exe /d /c rmdir "$Link" | Out-Null
    $removedExisting = $true
  }
  try {
    if (-not $IsRollback -and $env:ELANOUS_TEST_FAIL_STEP -eq 'junction-create') { throw 'injected junction-create failure' }
    New-Item -ItemType Junction -Path $Link -Target $Target | Out-Null
  } catch {
    $createError = $_.Exception.Message
    if ($removedExisting -and $previousTarget -and -not (Test-Path -LiteralPath $Link)) {
      try { New-Item -ItemType Junction -Path $Link -Target $previousTarget | Out-Null } catch { }
    }
    throw $createError
  }
}

function Restore-ReplacedFile([string] $Path, [string] $AsidePath, [bool] $ExistedBefore) {
  if ($AsidePath -and (Test-Path -LiteralPath $AsidePath)) {
    Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    Move-Item -LiteralPath $AsidePath -Destination $Path -Force -ErrorAction SilentlyContinue
  } elseif (-not $ExistedBefore) {
    Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
  }
}

function Install-BinaryWithRenameAside([string] $SourcePath, [string] $Destination) {
  $existedBefore = Test-Path -LiteralPath $Destination
  $aside = $null
  if ($existedBefore) {
    $aside = "$Destination.old-$PID"
    Remove-Item -LiteralPath $aside -Force -ErrorAction SilentlyContinue
    try {
      Move-Item -LiteralPath $Destination -Destination $aside -Force
      Write-LockStep 'bun-rename-aside' 'ok' $aside
    } catch {
      throw "file lock prevented renaming $Destination ($($_.Exception.Message)). Next: stop running elanous processes (eln nexus stop) and retry."
    }
  }
  try {
    Copy-Item -LiteralPath $SourcePath -Destination $Destination -Force
    Write-LockStep 'bun-copy' 'ok' $Destination
  } catch {
    $copyError = $_.Exception.Message
    if ($aside -and (Test-Path -LiteralPath $aside)) {
      Remove-Item -LiteralPath $Destination -Force -ErrorAction SilentlyContinue
      Move-Item -LiteralPath $aside -Destination $Destination -Force -ErrorAction SilentlyContinue
    }
    throw "file lock prevented updating $Destination ($copyError). Next: stop running elanous processes (eln nexus stop) and retry."
  }
  return @{ path = $Destination; aside = $aside; existedBefore = $existedBefore }
}

# WIN-KOREAN-USER-FIRST-SETUP: a .cmd file is written here as ASCII, so a Korean account folder became C:\Users\???\... and the
# shim pointed at nothing. Such a path is named from the shim's own folder or from %USERPROFILE%, which cmd expands itself.
# A plain-ASCII path stays absolute, as before.
function Get-ShimBunPath([string] $BunPath, [string] $BinDirectory) {
  if ($BunPath -notmatch '[^\x20-\x7e]') { return $BunPath }
  foreach ($root in @(@((Split-Path -Parent $BinDirectory), '%~dp0..'), @($env:USERPROFILE, '%USERPROFILE%'))) {
    if ($root[0] -and $BunPath.StartsWith($root[0] + '\', [StringComparison]::OrdinalIgnoreCase)) {
      $near = $root[1] + $BunPath.Substring($root[0].Length)
      if ($near -notmatch '[^\x20-\x7e]') { return $near }
    }
  }
  Fail "the path of bun.exe cannot be written into a command file: $BunPath" 1
}

# JSON for a file written as ASCII: every other character becomes \uXXXX, so a Korean path reads back unchanged.
function ConvertTo-AsciiJson($Value) {
  $json = $Value | ConvertTo-Json -Compress
  return [regex]::Replace($json, '[^\x00-\x7f]', [Text.RegularExpressions.MatchEvaluator] { param($m) '\u{0:x4}' -f [int][char]$m.Value })
}

# A command file a person changed is theirs: before it is rewritten its bytes are kept beside it under a dated name.
# Exactly what this installer writes (whatever bun it names) needs no copy. An earlier copy is never replaced.
function Save-ChangedCommandFile([string] $Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return }
  $name = Split-Path -Leaf $Path
  try {
    $bytes = [IO.File]::ReadAllBytes($Path)
    if ([Text.Encoding]::GetEncoding(28591).GetString($bytes) -match '\A@echo off\r\nrem elanous-wrapper\r\n"[^"\r\n]*bun(\.exe)?" "%~dp0\.\.\\current\\node_modules\\elanous\\bin\\elanous\.mjs" %\*\r\n\z') { return }
    $kept = [Convert]::ToBase64String($bytes)
    $dated = "$Path.$([DateTime]::Now.ToString('yyyyMMdd', [Globalization.CultureInfo]::InvariantCulture))"
    for ($i = 1; ; $i++) {
      $copy = if ($i -eq 1) { "$dated.bak" } else { "$dated-$i.bak" }
      if (-not (Test-Path -LiteralPath $copy)) { break }
      if ((Test-Path -LiteralPath $copy -PathType Leaf) -and [Convert]::ToBase64String([IO.File]::ReadAllBytes($copy)) -ceq $kept) { return }
    }
    $stream = [IO.File]::Open($copy, [IO.FileMode]::CreateNew)
    try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
  } catch {
    Fail ((Say 'could not keep a copy of the changed {0}, so it was not overwritten: {1}' '\ubc14\ub010 {0} \ud30c\uc77c\uc758 \uc0ac\ubcf8\uc744 \ub0a8\uae30\uc9c0 \ubabb\ud574 \ub36e\uc5b4\uc4f0\uc9c0 \uc54a\uc558\uc2b5\ub2c8\ub2e4: {1}') -f $name, $_.Exception.GetBaseException().GetType().Name) 1
  }
  Write-Output ((Say '{0} had been changed; your copy is kept as {1}' '{0} \ud30c\uc77c\uc774 \ubc14\ub00c\uc5b4 \uc788\uc5b4 \uc0ac\ubcf8\uc744 \ub0a8\uacbc\uc2b5\ub2c8\ub2e4: {1}') -f $name, (Split-Path -Leaf $copy))
}

function Set-ShimAtomic([string] $Path, [string] $Content) {
  $existedBefore = Test-Path -LiteralPath $Path
  $tmp = "$Path.tmp-$PID"
  $aside = $null
  try {
    Set-Content -LiteralPath $tmp -Value $Content -NoNewline -Encoding ascii
    Write-LockStep 'shim-stage' 'ok' $tmp
    if ($existedBefore) {
      $aside = "$Path.old-$PID"
      Remove-Item -LiteralPath $aside -Force -ErrorAction SilentlyContinue
      Move-Item -LiteralPath $Path -Destination $aside -Force
    }
    if ($env:ELANOUS_TEST_FAIL_STEP -eq 'eln-shim-swap' -and (Split-Path -Leaf $Path) -eq 'eln.cmd') {
      throw 'EPERM: injected eln-shim-swap failure'
    }
    Move-Item -LiteralPath $tmp -Destination $Path -Force
    Write-LockStep 'shim-swap' 'ok' $Path
    return @{ path = $Path; aside = $aside; existedBefore = $existedBefore }
  } catch {
    $shimError = $_.Exception.Message
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
    Restore-ReplacedFile $Path $aside $existedBefore
    throw "file lock prevented updating $Path ($shimError). Next: stop running elanous processes (eln nexus stop) and retry."
  }
}

function Get-JunctionTarget([string] $Link) {
  if (-not (Test-Path -LiteralPath $Link)) { return $null }
  $item = Get-Item -LiteralPath $Link -Force
  if (-not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $null }
  $resolvedTarget = $null
  if ($item.PSObject.Properties['LinkTarget'] -and $item.LinkTarget) { $resolvedTarget = [string]$item.LinkTarget }
  elseif ($item.Target) { $resolvedTarget = [string](@($item.Target)[0]) }
  if ($resolvedTarget -and $resolvedTarget -match '^(?:\\\\\?\\|\\\?\?\\)([A-Za-z]:\\.*)$') { $resolvedTarget = $Matches[1] }
  return $resolvedTarget
}

function Write-AsideCleanupManifest([string] $InstallPrefix, [string[]] $NewAsidePaths) {
  $validNew = @($NewAsidePaths | Where-Object { $_ -and (Test-Path -LiteralPath $_) })
  if ($validNew.Count -eq 0) { return }
  $manifestPath = Join-Path $InstallPrefix 'update-aside-cleanup.json'
  $existing = @()
  if (Test-Path -LiteralPath $manifestPath) {
    try {
      $parsed = Read-Text $manifestPath | ConvertFrom-Json
      if ($parsed -and $parsed.files) { $existing = @($parsed.files | Where-Object { $_ -is [string] -and $_ }) }
    } catch { $existing = @() }
  }
  $merged = New-Object 'System.Collections.Generic.List[string]'
  foreach ($entry in ($existing + $validNew)) {
    $value = [string]$entry
    if ($value -and -not $merged.Contains($value)) { $merged.Add($value) }
  }
  $payload = [ordered]@{ version = 1; files = [string[]]$merged.ToArray() }
  if ($env:ELANOUS_TEST_FAIL_STEP -eq 'cleanup-manifest') {
    throw 'injected cleanup-manifest failure'
  }
  (ConvertTo-AsciiJson $payload) | Set-Content -LiteralPath $manifestPath -NoNewline -Encoding ascii
}

for ($index = 0; $index -lt $RemainingArgs.Count; $index++) {
  switch ($RemainingArgs[$index]) {
    '--yes' { $Yes = $true }
    '--help' { $Help = $true }
    '--prefix' {
      if ($index + 1 -ge $RemainingArgs.Count) { Fail '--prefix needs a path' 2 }
      $Prefix = $RemainingArgs[++$index]
    }
    '--source' {
      if ($index + 1 -ge $RemainingArgs.Count) { Fail '--source needs a .tgz path or URL' 2 }
      $Source = $RemainingArgs[++$index]
    }
    '--no-modify-path' { $NoModifyPath = $true }
    '--no-bootstrap-bun' { $NoBootstrapBun = $true }
    default { Fail "unknown argument: $($RemainingArgs[$index])" 2 }
  }
}

if ($Help) { Show-Usage; exit 0 }

# Stay unattended by default. Tests trap the confirmation boundary before any download.
function Confirm-Installation {
  if ($env:ELANOUS_INSTALL_TEST_FAIL_PROMPT -eq '1') { Fail 'unexpected confirmation prompt' 1 }
}
if (-not $Yes) { Confirm-Installation }
# Windows PowerShell 5.1 answers en-US on a UTF-8 console (code page 65001), and that is what bun gives it: a Korean PC read English
# (12-24 Azure PC). The language the person chose for Windows is in the registry.
function Get-ShownLanguage {
  $culture = [Globalization.CultureInfo]::CurrentUICulture.Name
  if ($env:OS -ne 'Windows_NT' -or $culture -notmatch '^en') { return $culture }
  foreach ($from in @(@('HKCU:\Control Panel\Desktop', 'PreferredUILanguages'), @('HKCU:\Control Panel\International\User Profile', 'Languages'))) {
    try {
      $name = @((Get-ItemProperty -LiteralPath $from[0] -Name $from[1] -ErrorAction Stop).($from[1]))[0]
      if ($name) { return [string]$name }
    } catch { } # not set: ask the next place
  }
  return $culture
}
$installLang = if ($env:ELANOUS_INSTALL_LANG) { $env:ELANOUS_INSTALL_LANG } else { Get-ShownLanguage }
$installLang = if ($installLang -match '^ko(?:-|$)') { 'ko' } else { 'en' }

# WIN-ARM64-VM-TRIAL (0.2.40): Windows on ARM reports ARM64 via PROCESSOR_ARCHITECTURE (ARM64-native
# host) or PROCESSOR_ARCHITEW6432 (32-bit host on 64-bit Windows). bun, the required runtime, publishes
# no Windows ARM64 build (its installer fetches bun-windows-x64), so refuse before touching the prefix
# or the profile. Exit 78 (EX_CONFIG) keeps this distinct from 127 (required command missing) and 1.
# Third tier (re-issued fragment): a host that spawns PowerShell with a scrubbed environment block still
# reports its architecture through the .NET runtime (RuntimeInformation, in .NET since 4.7.1, the floor
# under PowerShell 5.1), so fall back to it only when both environment variables are absent. Guarded to
# Windows_NT: elsewhere the host architecture says nothing about Windows installability and the gate must
# keep its pre-fallback behavior. Uppercased: the enum prints Arm64, the check below reads ARM64.
$osArchitecture = $env:PROCESSOR_ARCHITEW6432
if (-not $osArchitecture) { $osArchitecture = $env:PROCESSOR_ARCHITECTURE }
if (-not $osArchitecture -and $env:OS -eq 'Windows_NT') {
  try { $osArchitecture = ([string][System.Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture).ToUpperInvariant() } catch { $osArchitecture = $null }
}
if ($osArchitecture -eq 'ARM64') {
  Fail (Say 'Windows on ARM (ARM64) is not supported yet: bun, the required runtime, has no Windows ARM64 build, so nothing was installed. Use x64 Windows for now (WIN-ARM64-VM-TRIAL tracks the first live measurement).' '\uc708\ub3c4\uc6b0 ARM(ARM64)\uc740 \uc544\uc9c1 \uc9c0\uc6d0\ud558\uc9c0 \uc54a\uc2b5\ub2c8\ub2e4: \ud544\uc218 \ub7f0\ud0c0\uc784 bun \uc5d0 \uc708\ub3c4\uc6b0 ARM64 \ube4c\ub4dc\uac00 \uc5c6\uc5b4 \uc544\ubb34\uac83\ub3c4 \uc124\uce58\ud558\uc9c0 \uc54a\uc558\uc2b5\ub2c8\ub2e4. \ub2f9\ubd84\uac04 x64 \uc708\ub3c4\uc6b0\ub97c \uc0ac\uc6a9\ud558\uc138\uc694(WIN-ARM64-VM-TRIAL \uce78\uc774 \uccab \uc2e4\uce21\uc744 \ucd94\uc801\ud569\ub2c8\ub2e4).') 78
}

if (-not $Prefix) {
  if ($env:ELANOUS_INSTALL_PREFIX) {
    $Prefix = $env:ELANOUS_INSTALL_PREFIX
  } else {
    $dataHome = Resolve-InstallerDataHome
    if (-not $dataHome) { Fail 'could not resolve an installation data directory' 1 }
    $Prefix = Join-Path $dataHome 'elanous'
  }
}
if (-not $Source -and $env:ELANOUS_INSTALL_SOURCE) { $Source = $env:ELANOUS_INSTALL_SOURCE }

$scriptDir = if ($PSCommandPath) { Split-Path -Parent $PSCommandPath } else { $null }
$repoRoot = if ($scriptDir) { [IO.Path]::GetFullPath((Join-Path $scriptDir '..')) } else { $null }
$installerPath = if ($scriptDir) { Join-Path $scriptDir 'install.sh' } else { $null }
$requiredCommands = Get-RequiredCommands $installerPath
$missingGit = -not (Get-Command git -ErrorAction SilentlyContinue)
$bootstrappedBun = $false
$script:bunSwap = $null
$installerUserHome = Resolve-InstallerUserHome
$bunUserBin = if ($installerUserHome) { Join-Path (Join-Path $installerUserHome '.bun') 'bin' } else { $null }
if (-not (Get-Command bun -ErrorAction SilentlyContinue) -and $bunUserBin -and (Test-Path -LiteralPath (Join-Path $bunUserBin 'bun.exe') -PathType Leaf)) {
  $env:PATH = $bunUserBin + [IO.Path]::PathSeparator + $env:PATH
}
# Preserve checkout required-command enforcement, including git, before changing any installation files.
foreach ($command in $requiredCommands) {
  if ($command -eq 'bun') { continue }
  if (-not (Get-Command $command -ErrorAction SilentlyContinue)) { Fail "required command missing: $command" 127 }
}
$isCheckout = $false
if ($installerPath -and (Test-Path -LiteralPath $installerPath) -and $repoRoot -and (Test-Path -LiteralPath (Join-Path $repoRoot 'package.json'))) {
  $isCheckout = (Read-Text (Join-Path $repoRoot 'package.json')) -match '"name":\s*"elanous"'
}
if ($isCheckout -and $missingGit) { Fail 'required command missing: git' 127 }
$bunVersion = '__ELANOUS_BUN_VERSION__'
if ($isCheckout -and (Test-Path -LiteralPath (Join-Path $repoRoot '.bun-version'))) {
  $bunVersion = (Read-Text (Join-Path $repoRoot '.bun-version')).Trim()
} elseif ($bunVersion -eq ('__ELANOUS_' + 'BUN_VERSION__') -and (Get-Command bun -ErrorAction SilentlyContinue)) {
  # An unbuilt standalone script has no release-embedded pin; use the already-installed Bun rather than reject -Source.
  $availableBunVersion = Invoke-Quiet { & bun --version }
  if ($availableBunVersion.ok -and $availableBunVersion.out.Trim() -match '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$') {
    $bunVersion = $availableBunVersion.out.Trim()
  }
}
if ($bunVersion -notmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$') {
  Fail 'pinned Bun version is missing or invalid' 1
}
$pinnedBunAvailable = $false
if (Get-Command bun -ErrorAction SilentlyContinue) {
  try {
    $installedBunVersion = (& bun --version 2>$null | Select-Object -Last 1).Trim()
    $pinnedBunAvailable = ($LASTEXITCODE -eq 0 -and $installedBunVersion -eq $bunVersion)
  } catch { $pinnedBunAvailable = $false }
}
$tempDirectory = $null
try {
if (-not $pinnedBunAvailable) {
  if ($NoBootstrapBun) { Fail "$(Say 'install pinned Bun version:' '\uc9c0\uc815\ub41c Bun \ubc84\uc804\uc744 \uc124\uce58\ud558\uc138\uc694:') $bunVersion" 127 }
  # Keep the installer-pinned runtime isolated; never replace a user's shared ~/.bun/bin/bun.exe.
  $runtimeDataHome = Resolve-InstallerDataHome
  if (-not $runtimeDataHome) { Fail 'could not resolve a Bun runtime directory' 1 }
  $bunBin = Join-Path (Join-Path (Join-Path $runtimeDataHome 'Elanous') 'runtime') 'bun'
  $bunBin = Join-Path $bunBin $bunVersion
  $pathBeforeBun = $env:PATH
  $bunTemp = Join-Path ([IO.Path]::GetTempPath()) ("elanous-bun-" + [guid]::NewGuid().ToString('N'))
  try {
    New-Item -ItemType Directory -Force -Path $bunTemp | Out-Null
    $githubArchive = Join-Path $bunTemp 'bun-windows-x64.zip'
    $githubUrl = "https://github.com/oven-sh/bun/releases/download/bun-v${bunVersion}/bun-windows-x64.zip"
    $githubChecksumUrl = "https://github.com/oven-sh/bun/releases/download/bun-v${bunVersion}/SHASUMS256.txt"
    $githubChecksumFile = Join-Path $bunTemp 'SHASUMS256.txt'
    $bunExecutable = $null
    # DOCTOR-REMEDY-CATALOG: the desktop app may hand over the same zip as a signed repair part (our Seoul CDN / GitHub mirror,
    # verified against its Ed25519 manifest) with its sha256; it is hashed again here, and the version check below still applies.
    if ($env:ELANOUS_BUN_ARCHIVE -and $env:ELANOUS_BUN_ARCHIVE_SHA256 -and (Test-Path -LiteralPath $env:ELANOUS_BUN_ARCHIVE -PathType Leaf)) {
      try {
        if ($PSVersionTable.PSEdition -eq 'Core') { $partHash = (Get-FileHash -LiteralPath $env:ELANOUS_BUN_ARCHIVE -Algorithm SHA256).Hash }
        else { $partHash = Get-InstallerSha256 $env:ELANOUS_BUN_ARCHIVE }
        if ($partHash -ieq $env:ELANOUS_BUN_ARCHIVE_SHA256) {
          $partExtract = Join-Path $bunTemp 'part'
          Expand-Archive -LiteralPath $env:ELANOUS_BUN_ARCHIVE -DestinationPath $partExtract -Force
          $bunExecutable = Get-ChildItem -LiteralPath $partExtract -Filter 'bun.exe' -File -Recurse | Select-Object -First 1 -ExpandProperty FullName
          if ($bunExecutable) { Write-Output 'Bun runtime from the verified repair part' }
        }
      } catch { $bunExecutable = $null }
    }
    if (-not $bunExecutable -and (Invoke-DownloadWithRetry $githubUrl $githubArchive) -and (Invoke-DownloadWithRetry $githubChecksumUrl $githubChecksumFile)) {
      try {
        $checksumLine = [regex]::Match((Read-Text $githubChecksumFile), '(?m)^([0-9a-fA-F]{64})[ \t]+(?:\*)?bun-windows-x64\.zip\s*$')
        if ($checksumLine.Success) {
          $expected = $checksumLine.Groups[1].Value
          if ($PSVersionTable.PSEdition -eq 'Core') {
            $actual = (Get-FileHash -LiteralPath $githubArchive -Algorithm SHA256).Hash
          } else { $actual = Get-InstallerSha256 $githubArchive }
          if ($expected -ieq $actual) {
            $githubExtract = Join-Path $bunTemp 'github'
            Expand-Archive -LiteralPath $githubArchive -DestinationPath $githubExtract -Force
            $bunExecutable = Get-ChildItem -LiteralPath $githubExtract -Filter 'bun.exe' -File -Recurse | Select-Object -First 1 -ExpandProperty FullName
          }
        }
      } catch { $bunExecutable = $null }
    }
    if ($bunExecutable) {
      $githubBunVersion = Invoke-Quiet { & $bunExecutable --version }
      if (-not $githubBunVersion.ok -or $githubBunVersion.out.Trim() -ne $bunVersion) { $bunExecutable = $null }
    }
    if (-not $bunExecutable) {
      $npmMetadataUrl = "https://registry.npmjs.org/@oven%2fbun-windows-x64/$bunVersion"
      $npmMetadataFile = Join-Path $bunTemp 'bun-npm-metadata.json'
      if (-not (Invoke-DownloadWithRetry $npmMetadataUrl $npmMetadataFile)) { Fail "bun $bunVersion metadata download failed from npm registry" 1 }
      try { $npmMetadata = Read-Text $npmMetadataFile | ConvertFrom-Json } catch { Fail "bun $bunVersion npm metadata is invalid" 1 }
      $npmUrl = [string]$npmMetadata.dist.tarball
      $npmIntegrity = [string]$npmMetadata.dist.integrity
      $trustedNpmUrl = '^https://registry\.npmjs\.org/@oven/bun-windows-x64/-/bun-windows-x64-' + [regex]::Escape($bunVersion) + '\.tgz$'
      if ($npmUrl -notmatch $trustedNpmUrl -or -not $npmIntegrity) { Fail "bun $bunVersion npm metadata has no trusted tarball URL or SHA512 integrity" 1 }
      $npmArchive = Join-Path $bunTemp 'bun-npm.tgz'
      if (-not (Invoke-DownloadWithRetry $npmUrl $npmArchive)) { Fail "bun $bunVersion npm tarball download failed" 1 }
      if (-not (Test-Sha512Integrity $npmArchive $npmIntegrity)) { Fail "bun $bunVersion npm tarball SHA512 integrity mismatch" 1 }
      $npmExtract = Join-Path $bunTemp 'npm'
      New-Item -ItemType Directory -Force -Path $npmExtract | Out-Null
      $tarCommand = if ($env:OS -eq 'Windows_NT') { 'tar.exe' } else { 'tar' }
      Push-Location -LiteralPath $bunTemp
      try { & $tarCommand -xzf 'bun-npm.tgz' -C 'npm' 'package/bin/bun.exe' } finally { Pop-Location }
      if ($LASTEXITCODE -ne 0) { Fail "bun $bunVersion npm package extraction failed" 1 }
      $bunExecutable = Join-Path $npmExtract 'package/bin/bun.exe'
      if (-not (Test-Path -LiteralPath $bunExecutable -PathType Leaf)) { Fail "bun $bunVersion npm package has no bun.exe" 1 }
    }
    $downloadedBunVersion = (& $bunExecutable --version 2>$null | Select-Object -Last 1).Trim()
    if ($LASTEXITCODE -ne 0 -or $downloadedBunVersion -ne $bunVersion) { Fail "downloaded bun version mismatch: expected $bunVersion actual $downloadedBunVersion" 1 }
    New-Item -ItemType Directory -Force -Path $bunBin | Out-Null
    $bunDest = Join-Path $bunBin 'bun.exe'
    $script:bunSwap = [hashtable](Install-BinaryWithRenameAside $bunExecutable $bunDest)
    # Keep the test universe executable on Unix PowerShell; Windows resolves bun.exe as bun.
    if ($env:OS -ne 'Windows_NT') {
      Copy-Item -LiteralPath (Join-Path $bunBin 'bun.exe') -Destination (Join-Path $bunBin 'bun') -Force
      & chmod +x (Join-Path $bunBin 'bun')
    }
  } catch { Fail "$(Say 'bun bootstrap failed:' 'bun \uc124\uce58 \uc2e4\ud328:') $($_.Exception.Message)" 1 }
  finally { Remove-Item -LiteralPath $bunTemp -Recurse -Force -ErrorAction SilentlyContinue }
  $env:PATH = $bunBin + [IO.Path]::PathSeparator + $pathBeforeBun
  if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
    Fail (Say 'bun bootstrap failed: bun not found after installation' 'bun \uc124\uce58 \uc2e4\ud328: \uc124\uce58 \ub4a4\uc5d0\ub3c4 bun \uc744 \ucc3e\uc744 \uc218 \uc5c6\uc2b5\ub2c8\ub2e4') 1
  }
  $bootstrappedBun = $true
}
$bunPath = (Get-Command bun).Source

# A standalone installer fetches a verified release; explicit sources and checkouts keep their existing paths.
$releaseDirectory = $null
if (-not $Source -and -not $isCheckout) {
  $releaseBase = if ($env:ELANOUS_RELEASE_BASE) { $env:ELANOUS_RELEASE_BASE } else { 'https://github.com/ElanvitalAI/elanous/releases' }
  $releaseDirectory = $releaseBase.TrimEnd('/') + $(if ($env:ELANOUS_VERSION) { '/download/v' + $env:ELANOUS_VERSION + '/' } else { '/latest/download/' })
}

$profilePath = $null
$markerStart = '# >>> elanous installer PATH >>>'
$markerEnd = '# <<< elanous installer PATH <<<'
New-Item -ItemType Directory -Force -Path $Prefix | Out-Null
$Prefix = (Resolve-Path -LiteralPath $Prefix).Path
$privateCacheDir = Join-Path $Prefix 'cache'
if ([string]::IsNullOrWhiteSpace($script:callerCacheDir)) {
  $env:BUN_INSTALL_CACHE_DIR = $privateCacheDir
}
$privateCacheIsLink = (Test-Path -LiteralPath $privateCacheDir) -and (((Get-Item -LiteralPath $privateCacheDir -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)
if ($env:BUN_INSTALL_CACHE_DIR -eq $privateCacheDir -and -not $privateCacheIsLink) {
  New-Item -ItemType Directory -Force -Path $privateCacheDir | Out-Null
  $ownedCacheLockPath = Join-Path $Prefix '.owned-cache-install.lock'
  try {
    New-Item -Path $ownedCacheLockPath -ItemType Directory -ErrorAction Stop | Out-Null
    $script:ownedCacheLock = $ownedCacheLockPath
  } catch {
    Fail 'The private installer cache is busy or its lock needs inspection; no installation was started.' 1
  }
}
$script:prefixInstallJsonPath = Join-Path -Path $Prefix -ChildPath 'install.json'
if (Test-Path -LiteralPath $script:prefixInstallJsonPath -PathType Leaf) {
  $script:prefixInstallJsonExistedBefore = $true
  $script:prefixInstallJsonContentBefore = Read-Text $script:prefixInstallJsonPath
} else {
  $script:prefixInstallJsonExistedBefore = $false
  $script:prefixInstallJsonContentBefore = $null
}
$pathLiteral = (Join-Path $Prefix 'bin') -replace "['\u2018-\u201b]", '$0$0'
$pathLine = '$env:PATH = ''' + $pathLiteral + ''' + [IO.Path]::PathSeparator + $env:PATH'
# WIN-KOREAN-USER-FIRST-SETUP: Windows PowerShell 5.1 writes and reads a profile in the ANSI code page, so a Korean account folder
# is named through $env:USERPROFILE. A block an earlier installer wrote (whole or garbled) is ours when the rest of it matches.
$pathOwn = $pathLine
if ($pathLiteral -match '[^\x20-\x7e]' -and $env:USERPROFILE) {
  $homeLiteral = $env:USERPROFILE -replace "['\u2018-\u201b]", '$0$0'
  if ($pathLiteral.StartsWith($homeLiteral + '\', [StringComparison]::OrdinalIgnoreCase)) {
    $pathTail = $pathLiteral.Substring($homeLiteral.Length)
    if ($pathTail -notmatch '[^\x20-\x7e]') {
      $pathOwn = $pathTail + ''' + [IO.Path]::PathSeparator + $env:PATH'
      $pathLine = '$env:PATH = $env:USERPROFILE + ''' + $pathOwn
    }
  }
}
if (-not $NoModifyPath) {
  $profilePath = Resolve-InstallerProfilePath
  if ($profilePath) { $profilePath = Open-InstallerProfile $profilePath }
  if ($profilePath) {
    $profileContent = Read-Text $profilePath
    if ($profileContent.Contains($markerStart) -and -not $profileContent.Contains($pathOwn)) {
      Fail 'PATH block already points to a different installation prefix' 1
    }
  }
}

$tempDirectory = Join-Path ([IO.Path]::GetTempPath()) ("elanous-install-" + [guid]::NewGuid().ToString('N'))
$metadataCommit = $null
$versionSuffix = ''
  New-Item -ItemType Directory -Force -Path $tempDirectory | Out-Null
  $installTarball = Join-Path $tempDirectory 'package.tgz'
  if ($releaseDirectory) {
    $packageUrl = $releaseDirectory + 'elanous.tgz'
    $checksumUrl = $releaseDirectory + 'SHA256SUMS'
    $checksumFile = Join-Path $tempDirectory 'SHA256SUMS'
    $releaseVerified = $false
    try {
      if ($packageUrl -match '^file://') { Copy-Item -LiteralPath ([uri]$packageUrl).LocalPath -Destination $installTarball; $packageDownloaded = $true }
      else { $packageDownloaded = Invoke-DownloadWithRetry $packageUrl $installTarball }
      if ($packageDownloaded) {
        if ($checksumUrl -match '^file://') { Copy-Item -LiteralPath ([uri]$checksumUrl).LocalPath -Destination $checksumFile; $checksumDownloaded = $true }
        else { $checksumDownloaded = Invoke-DownloadWithRetry $checksumUrl $checksumFile }
      } else { $checksumDownloaded = $false }
      if ($packageDownloaded -and $checksumDownloaded) {
        $checksumLine = [regex]::Match((Read-Text $checksumFile), '(?m)^([0-9a-fA-F]{64})[ \t]+elanous\.tgz\s*$')
        if ($checksumLine.Success) {
          $expected = $checksumLine.Groups[1].Value
          if ($PSVersionTable.PSEdition -eq 'Core') {
            $actual = (Get-FileHash -LiteralPath $installTarball -Algorithm SHA256).Hash
          } else { $actual = Get-InstallerSha256 $installTarball }
          if ($expected -ieq $actual) {
            $packageManifestResult = Read-PackageManifest $installTarball
            if ($packageManifestResult.ok) {
              try {
                $packageManifest = $packageManifestResult.out | ConvertFrom-Json
                $manifestVersion = [string]$packageManifest.version
                $releaseVerified = ($packageManifest.name -eq 'elanous' -and $manifestVersion -and $manifestVersion -notmatch '[\\/]|\.\.')
              } catch { $releaseVerified = $false }
            }
          }
        }
      }
    } catch { $releaseVerified = $false }
    if ($releaseVerified) {
      $metadataSource = $packageUrl
    } else {
      if ($env:ELANOUS_RELEASE_BASE) { Fail "custom ELANOUS_RELEASE_BASE download or checksum verification failed: $packageUrl" 1 }
      Remove-Item -LiteralPath $installTarball,$checksumFile -Force -ErrorAction SilentlyContinue
      $registryVersion = if ($env:ELANOUS_VERSION) { '/' + $env:ELANOUS_VERSION.TrimStart('v') } else { '/latest' }
      $registryMetadataUrl = 'https://registry.npmjs.org/elanous' + $registryVersion
      $registryMetadataFile = Join-Path $tempDirectory 'elanous-npm-metadata.json'
      if (-not (Invoke-DownloadWithRetry $registryMetadataUrl $registryMetadataFile)) { Fail 'elanous release download failed from GitHub and npm registry' 1 }
      try { $registryMetadata = Read-Text $registryMetadataFile | ConvertFrom-Json } catch { Fail 'invalid elanous npm registry metadata' 1 }
      $registryPackageUrl = [string]$registryMetadata.dist.tarball
      $registryIntegrity = [string]$registryMetadata.dist.integrity
      if ($registryPackageUrl -notmatch '^https://registry\.npmjs\.org/elanous/' -or -not $registryIntegrity) {
        Fail 'elanous npm registry metadata is missing a trusted tarball URL or integrity' 1
      }
      if (-not (Invoke-DownloadWithRetry $registryPackageUrl $installTarball)) { Fail 'elanous npm registry tarball download failed' 1 }
      if (-not (Test-Sha512Integrity $installTarball $registryIntegrity)) { Fail 'elanous npm registry tarball SHA512 integrity mismatch' 1 }
      $metadataSource = $registryPackageUrl
    }
  } elseif ($Source -match '^https?://') {
    try { Invoke-WebRequest -UseBasicParsing -Uri $Source -OutFile $installTarball } catch { Fail "download failed: $Source" 1 }
    $metadataSource = $Source
  } elseif ($Source) {
    if (-not (Test-Path -LiteralPath $Source -PathType Leaf)) { Fail "source tarball missing: $Source" 2 }
    Copy-Item -LiteralPath $Source -Destination $installTarball
    $metadataSource = (Resolve-Path -LiteralPath $Source).Path
  } else {
    if (-not (Test-Path -LiteralPath (Join-Path $repoRoot 'apps\pwa\out\index.html'))) {
      [Console]::Error.WriteLine('WARNING: PWA build not found (apps/pwa/out/index.html) - the installed copy will have no web UI. Build it first: bun bin/elanous.mjs nexus build')
    }
    Push-Location $repoRoot
    try {
      & bun pm pack --destination $tempDirectory | Out-Null
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally { Pop-Location }
    $packed = Get-ChildItem -LiteralPath $tempDirectory -Filter '*.tgz' | Where-Object { $_.Name -ne 'package.tgz' } | Select-Object -First 1 -ExpandProperty FullName
    if (-not $packed) { Fail 'package tarball was not created' 1 }
    Move-Item -LiteralPath $packed -Destination $installTarball
    # bun pm pack drops a gitignored apps/pwa/out (a real directory or a symlink to .pwa-generations) - put its files in the tarball, as install.sh does.
    if (Test-Path -LiteralPath (Join-Path $repoRoot 'apps\pwa\out\index.html')) {
      Push-Location $repoRoot
      try {
        # Single quotes inside the script: Windows PowerShell 5.1 mangles embedded double quotes in native arguments.
        & bun -e 'import { packPwaOutput } from ''./scripts/lib/pack-pwa-output.ts''; packPwaOutput(process.argv[1], process.argv[2]);' $repoRoot $installTarball
        if ($LASTEXITCODE -ne 0) { Fail 'PWA output could not be added to the package tarball' 1 }
      } finally { Pop-Location }
    }
    $metadataSource = $repoRoot
    # Only a checkout install is this repo. A missing git or a failed rev-parse stays empty - the install does not die.
    $head = Invoke-Quiet { git -C $repoRoot rev-parse HEAD }
    if ($head.ok -and $head.out.Trim()) {
      $metadataCommit = $head.out.Trim()
      # A checkout always carries the same package.json version - name the folder by version + short commit so a
      # reinstall never overwrites the previous build. Tracked changes that differ from the commit add `-dirty`.
      $versionSuffix = '-' + $metadataCommit.Substring(0, [Math]::Min(12, $metadataCommit.Length))
      $dirty = Invoke-Quiet { git -C $repoRoot status --porcelain --untracked-files=no }
      if ($dirty.ok -and $dirty.out.Trim()) { $versionSuffix += '-dirty' }
    }
  }

  # Read the version from the tarball "before" installing, so the build goes straight into versions\<name>.
  $packageText = Read-PackageManifest $installTarball
  $packageVersion = if ($packageText.ok) { try { [string](($packageText.out | ConvertFrom-Json).version) } catch { '' } } else { '' }
  if (-not $packageVersion) { Fail "package version missing in tarball: $installTarball" 1 }
  if ($packageVersion -match '[\\/]|\.\.') { Fail "unsafe package version: $packageVersion" 1 }
  $versionName = "$packageVersion$versionSuffix"
  $versionDirectory = Join-Path $Prefix "versions\$versionName"
  $versionsDirectory = Join-Path $Prefix 'versions'
  New-Item -ItemType Directory -Force -Path $versionsDirectory | Out-Null
  $treeInstalled = $false
  $treeArchive = $null
  if ($env:ELANOUS_TREE_ARCHIVE -and (Test-Path -LiteralPath $env:ELANOUS_TREE_ARCHIVE -PathType Leaf)) {
    $treeArchive = $env:ELANOUS_TREE_ARCHIVE
    $treeExpected = [string]$env:ELANOUS_TREE_SHA256 # from the signed manifest, handed over by the app
  } elseif ($Source -and -not ($Source -match '^https?://')) {
    $candidateTree = Join-Path (Split-Path -Parent $Source) 'elanous-tree.tgz'
    if (Test-Path -LiteralPath $candidateTree -PathType Leaf) {
      $treeArchive = $candidateTree
      $treeExpected = if (Test-Path -LiteralPath "$candidateTree.sha256" -PathType Leaf) { [string](Get-Content -LiteralPath "$candidateTree.sha256" -TotalCount 1) } else { '' }
    }
  }
  if ($treeArchive -and -not (Test-Path -LiteralPath $versionDirectory)) {
    $treeNear = Join-Path $tempDirectory 'elanous-tree.tgz'
    try { New-Item -ItemType HardLink -Path $treeNear -Target $treeArchive -ErrorAction Stop | Out-Null }
    catch { Copy-Item -LiteralPath $treeArchive -Destination $treeNear -ErrorAction Stop }
    Push-Location -LiteralPath $tempDirectory
    try { $treeHeader = Invoke-Quiet { tar -xzOf 'elanous-tree.tgz' 'elanous-tree.json' } } finally { Pop-Location }
    $treeReason = ''
    try {
      if (-not $treeHeader.ok) { throw 'archive cannot be read' }
      $treeInfo = $treeHeader.out | ConvertFrom-Json -ErrorAction Stop
      if ($treeInfo.format -ne 1 -or $treeInfo.os -ne 'win32' -or $treeInfo.cpu -ne 'x64' -or $treeInfo.packageSha256 -notmatch '^[0-9a-fA-F]{64}$') { throw 'archive metadata is invalid' }
      $packageHash = (Get-FileHash -LiteralPath $installTarball -Algorithm SHA256 -ErrorAction Stop).Hash
      if ($treeInfo.packageSha256 -eq $packageHash) {
        # A short name: the longest packed path is 173 characters and a plain Windows path ends at 260.
        $partial = Join-Path $versionsDirectory ('p-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $partial -ErrorAction Stop | Out-Null
        try {
          $partialArchive = Join-Path $partial 'elanous-tree.tgz'
          try { New-Item -ItemType HardLink -Path $partialArchive -Target $treeNear -ErrorAction Stop | Out-Null }
          catch { Copy-Item -LiteralPath $treeNear -Destination $partialArchive -ErrorAction Stop }
          # The very file that is unpacked next, whole: one changed byte refuses it.
          if ("$treeExpected".Trim() -notmatch '^[0-9a-fA-F]{64}$') { throw 'archive hash is missing' }
          if ((Get-FileHash -LiteralPath $partialArchive -Algorithm SHA256 -ErrorAction Stop).Hash -ne "$treeExpected".Trim()) { throw 'archive hash does not match' }
          Push-Location -LiteralPath $partial
          try { $treeExtracted = Invoke-Quiet { tar -xzf 'elanous-tree.tgz' } } finally { Pop-Location }
          Remove-Item -LiteralPath $partialArchive -Force -ErrorAction Stop
          if (-not $treeExtracted.ok) { throw 'archive extraction failed' }
          $modules = Join-Path $partial 'node_modules'
          $binDir = Join-Path $modules '.bin'
          New-Item -ItemType Directory -Path $binDir -Force -ErrorAction Stop | Out-Null
          foreach ($command in $treeInfo.commands) {
            if ($command.name -notmatch '^[a-zA-Z0-9._-]+$' -or $command.file -notmatch '^[a-zA-Z0-9_@./+ -]+$' -or $command.file -match '(^|/)\.\.(/|$)') { throw 'command metadata is invalid' }
            $target = Join-Path $modules $command.file
            if (-not (Test-Path -LiteralPath $target -PathType Leaf)) { throw 'command target is missing' }
            $shimBun = Get-ShimBunPath $bunPath $binDir
            $entry = $command.file.Replace('/', '\')
            $content = '@echo off' + "`r`n" + '"' + $shimBun + '" "%~dp0..\' + $entry + '" %*' + "`r`n"
            [IO.File]::WriteAllText((Join-Path $binDir ($command.name + '.cmd')), $content, [Text.Encoding]::ASCII)
          }
          $actualFiles = @(Get-ChildItem -LiteralPath $modules -Recurse -File -Force -ErrorAction Stop | Where-Object { -not $_.FullName.StartsWith($binDir + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase) })
          $totalBytes = [long]0
          $actual = @{}
          foreach ($file in $actualFiles) {
            if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'archive contains a link' }
            $totalBytes += $file.Length
            $relative = 'node_modules/' + $file.FullName.Substring($modules.Length + 1).Replace('\', '/')
            $actual[$relative] = $file.FullName
          }
          if ($actualFiles.Count -ne [long]$treeInfo.files -or $totalBytes -ne [long]$treeInfo.bytes) { throw 'file count or size does not match' }
          $seen = @{}
          foreach ($line in (Get-Content -LiteralPath (Join-Path $partial 'elanous-tree.sha256') -Encoding UTF8 -ErrorAction Stop)) {
            if ($line -notmatch '^([0-9a-fA-F]{64})  (node_modules/.+)$') { throw 'file list is invalid' }
            $expected = $Matches[1]; $relative = $Matches[2]
            if ($seen.ContainsKey($relative) -or -not $actual.ContainsKey($relative)) { throw 'file list does not match' }
            $seen[$relative] = $true
            # The whole archive matched its SHA-256 just before it was unpacked.
            # Opening all 37,000 files again costs minutes: the virus scanner reads each one. Hash what Windows runs directly.
            if ($relative -match '^node_modules/elanous/(package\.json$|bin/)' -or $relative -match '\.(node|dll|exe)$') {
              if ((Get-FileHash -LiteralPath $actual[$relative] -Algorithm SHA256 -ErrorAction Stop).Hash -ne $expected) { throw 'file hash does not match' }
            }
          }
          if ($seen.Count -ne $actual.Count) { throw 'file list does not match' }
          Move-Item -LiteralPath $partial -Destination $versionDirectory -ErrorAction Stop
          $treeInstalled = $true
        } finally { if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Recurse -Force -ErrorAction SilentlyContinue } }
      }
    } catch { $treeReason = $_.Exception.Message }
    if ($treeReason) {
      # Nothing of the archive was kept. The package is installed the way it was before the archive existed.
      Write-Output "Bundled files not used: $treeReason. Installing the dependencies one by one"
    }
  }
  $ownedCacheNew = '0'
  if (-not $treeInstalled -and $script:ownedCacheLock) {
    try {
      $sha512 = [Security.Cryptography.SHA512]::Create()
      try {
        $stream = [IO.File]::OpenRead($installTarball)
        try {
          $hashBytes = $sha512.ComputeHash($stream)
        } finally { $stream.Dispose() }
      } finally { $sha512.Dispose() }
      $ownedCacheDigest = ([BitConverter]::ToString($hashBytes) -replace '-', '').ToLowerInvariant()
      $ownedCacheEntry = Join-Path $privateCacheDir ("@T@sha512-" + $ownedCacheDigest.Substring(0, 32) + "@@@1")
      if (-not (Test-Path -LiteralPath $ownedCacheEntry)) { $ownedCacheNew = '1' }
    } catch {
      Fail 'Could not identify private cache archive.' 1
    }
  }
  if (-not $treeInstalled) {
  New-Item -ItemType Directory -Force -Path $versionDirectory | Out-Null
  $packagePath = Join-Path $versionDirectory 'package.json'
  if (-not (Test-Path -LiteralPath $packagePath)) { Set-Content -LiteralPath $packagePath -Value '{"private":true}' -NoNewline }

  # The bun cache is empty on a fresh machine, so `--offline` alone fails there - cache first, then the registry.
  # WIN-FIRSTRUN-BUN-ADD-HANG: a package that ships with its dependency cache (elanous-deps-cache.tgz next to -Source: the
  # desktop app's resources\cli) installs with no registry at all - a company proxy or a slow link no longer stalls the first run.
  # An incomplete or unreadable cache only fails the offline try; the registry road below stays the fallback.
  # The desktop app may hand over a cache it fetched and verified itself (DOCTOR-REMEDY-CATALOG: signed manifest + sha256 from a
  # mirror or a repair kit file) through ELANOUS_DEPS_CACHE_ARCHIVE; a cache next to -Source (a build that bundles it) also counts.
  $bundledDepsCache = $null
  $bundledForThisPackage = $false
  $depsCacheArchive = $null
  if ($env:ELANOUS_DEPS_CACHE_ARCHIVE -and (Test-Path -LiteralPath $env:ELANOUS_DEPS_CACHE_ARCHIVE -PathType Leaf)) {
    $depsCacheArchive = $env:ELANOUS_DEPS_CACHE_ARCHIVE
  } elseif ($Source -and -not ($Source -match '^https?://')) {
    $depsCacheArchive = Join-Path (Split-Path -Parent $Source) 'elanous-deps-cache.tgz'
  }
  if ($depsCacheArchive) {
    if (Test-Path -LiteralPath $depsCacheArchive -PathType Leaf) {
      $bundledDepsCache = Join-Path $tempDirectory 'bun-cache'
      New-Item -ItemType Directory -Force -Path $bundledDepsCache | Out-Null
      Write-Output 'Unpacking bundled dependencies (no network needed)'
      $depsCacheNear = Join-Path $tempDirectory 'deps-cache.tgz'
      try {
        try { New-Item -ItemType HardLink -Path $depsCacheNear -Target $depsCacheArchive -ErrorAction Stop | Out-Null }
        catch { Copy-Item -LiteralPath $depsCacheArchive -Destination $depsCacheNear -Force -ErrorAction Stop }
        Push-Location -LiteralPath $tempDirectory
        try { $unpacked = Invoke-Quiet { tar -xzf 'deps-cache.tgz' -C 'bun-cache' } } finally { Pop-Location }
      } catch { $unpacked = @{ ok = $false; out = '' } }
      finally { Remove-Item -LiteralPath $depsCacheNear -Force -ErrorAction SilentlyContinue }
      if ($unpacked.ok) {
        try {
          $cacheFingerprint = (Get-Content -LiteralPath (Join-Path $bundledDepsCache 'elanous-package.sha256') -Raw -ErrorAction Stop).Trim()
          $packageFingerprint = (Get-FileHash -LiteralPath $installTarball -Algorithm SHA256 -ErrorAction Stop).Hash
          if ($cacheFingerprint -notmatch '^[0-9a-fA-F]{64}$' -or $cacheFingerprint -ne $packageFingerprint) { throw 'fingerprint mismatch' }
          $bundledForThisPackage = $true
          Write-Output 'Dependency cache fingerprint matches package - using offline road'
        } catch {
          # The offline try cannot work, but the packages both versions share need no second download.
          Write-Output 'Dependency cache fingerprint missing, unreadable, or mismatched - using registry road'
        }
      } else {
        Write-Output 'Dependency cache unreadable - using registry road'
        $bundledDepsCache = $null
      }
    }
  }
  Push-Location $versionDirectory
  $cacheDirBefore = $env:BUN_INSTALL_CACHE_DIR
  $registryBefore = $env:BUN_CONFIG_REGISTRY
  try {
    # With the bundled cache the registry road (below) only fetches what the cache lacks. Without one the person's own bun cache
    # stays in use: an update then downloads only the packages that changed.
    if ($bundledDepsCache) { $env:BUN_INSTALL_CACHE_DIR = $bundledDepsCache }
    # bun keys cached package lists by registry URL: a company mirror (.npmrc / NPM_CONFIG_REGISTRY) would miss every entry of
    # a cache filled against the public registry. The offline try names that registry; the registry road keeps the person's.
    $offline = @{ ok = $false }
    if ($bundledForThisPackage) {
      $env:BUN_CONFIG_REGISTRY = 'https://registry.npmjs.org/'
      try { $offline = Invoke-Quiet { bun add --no-save --offline $installTarball } }
      finally { $env:BUN_CONFIG_REGISTRY = $registryBefore }
      if ($offline.ok) { Write-Output 'Installed dependencies from the bundled cache' }
      else { [Console]::Error.WriteLine('dependencies not in the local bun cache - fetching them from the npm registry') }
    } else { Write-Output 'No matching readable dependency cache - using registry road' }
    if (-not $offline.ok) {
      & bun add --no-save $installTarball
      $registryExit = $LASTEXITCODE
      if ($registryExit -ne 0) {
        # 12-24 Azure PC without a network: hundreds of "DNSResolveFailed" lines, three quiet minutes, then nothing. The last line says what to do.
        $script:lastWords = (Say 'The files needed could not be downloaded. Connect to the internet, then try again.' '\ud544\uc694\ud55c \ud30c\uc77c\uc744 \ub0b4\ub824\ubc1b\uc9c0 \ubabb\ud588\uc2b5\ub2c8\ub2e4. \uc778\ud130\ub137\uc5d0 \uc5f0\uacb0\ud55c \ub4a4 \ub2e4\uc2dc \ub20c\ub7ec \uc8fc\uc138\uc694.')
        exit $registryExit
      }
    }
  } finally {
    $env:BUN_INSTALL_CACHE_DIR = $cacheDirBefore
    Pop-Location
  }
  }

  $installedEntrypoint = Join-Path $versionDirectory 'node_modules\elanous\bin\elanous.mjs'
  if (-not (Test-Path -LiteralPath $installedEntrypoint -PathType Leaf)) { Fail "installed elanous entrypoint missing: $installedEntrypoint" 1 }
  $currentLink = Join-Path $Prefix 'current'
  $script:currentLink = $currentLink
  if (Test-Path -LiteralPath $currentLink) {
    $currentItem = Get-Item -LiteralPath $currentLink -Force
    if (-not ($currentItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) { Fail "$currentLink exists and is not a junction - refusing to replace it" 1 }
  }
  $previousCurrentTarget = Get-JunctionTarget $currentLink
  $script:previousCurrentTarget = $previousCurrentTarget

  $binDirectory = Join-Path $Prefix 'bin'
  New-Item -ItemType Directory -Force -Path $binDirectory | Out-Null
  $shimPath = Join-Path $binDirectory 'elanous.cmd'
  # The shim names bun by its absolute path so `elanous` works in a shell whose PATH lacks ~\.bun\bin.
  $shimBun = Get-ShimBunPath $bunPath $binDirectory
  $shimContent = "@echo off`r`nrem elanous-wrapper`r`n`"$shimBun`" `"%~dp0..\current\node_modules\elanous\bin\elanous.mjs`" %*`r`n"
  $elnShim = Join-Path $binDirectory 'eln.cmd'
  if ((Test-Path -LiteralPath $elnShim) -and ((Get-Item -LiteralPath $elnShim -Force).Attributes -band [IO.FileAttributes]::ReparsePoint -or
      (Read-Text $elnShim) -notmatch '(?m)^rem elanous-wrapper\r?$')) {
    Fail "eln shim exists and is not installer-owned; refusing to overwrite or claim it: $elnShim" 1
  }
  Save-ChangedCommandFile $shimPath
  Save-ChangedCommandFile $elnShim
  $script:elanousShimSwap = $null
  $script:elnShimSwap = $null
  try {
    $script:elanousShimSwap = [hashtable](Set-ShimAtomic $shimPath $shimContent)
    # Stage to a temp file and swap instead of direct Set-Content -LiteralPath $elnShim -Value $shimContent so readers never see a half-written shim.
    $script:elnShimSwap = [hashtable](Set-ShimAtomic $elnShim $shimContent)
    # Switch the current junction only after bun.exe and both shims succeeded so failures never leave a half-switched install.
    Set-Junction (Join-Path $Prefix 'current') $versionDirectory
    Write-LockStep 'junction-switch' 'ok' $currentLink
  } catch {
    $swapError = $_.Exception.Message
    Invoke-InstallRollback
    Fail $swapError 1
  }

  $processPathEntries = @(($env:PATH -split [regex]::Escape([string][IO.Path]::PathSeparator)) | Where-Object {
    $_ -and -not [string]::Equals([string]$_, $binDirectory, [StringComparison]::OrdinalIgnoreCase)
  })
  $env:PATH = (@($binDirectory) + $processPathEntries) -join [IO.Path]::PathSeparator
  $elnOnPath = $true
  if ($env:OS -eq 'Windows_NT') {
    # Not where.exe: it writes `?` for a letter the PC's character set lacks, so under a Korean account name on an English
    # Windows a finished install looked like another eln and was rolled back (WIN-INSTALLER-WHERE-NON-ASCII).
    $resolvedElnPaths = @(Get-Command eln -CommandType Application -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })
    $resolvedPath = if ($resolvedElnPaths.Count -gt 0) { [string]$resolvedElnPaths[0] } else { '<not found>' }
    if (-not [string]::Equals([IO.Path]::GetFullPath($resolvedPath), [IO.Path]::GetFullPath($elnShim), [StringComparison]::OrdinalIgnoreCase)) {
      Fail "installed eln shim is not first on the current PATH: expected $elnShim, resolved $resolvedPath" 1
    }
  }

  $installedPackage = Join-Path $Prefix 'current\node_modules\elanous\package.json'
  if (-not (Test-Path -LiteralPath $installedPackage)) { Fail "package version missing: $installedPackage" 1 }
  $version = (Read-Text $installedPackage | ConvertFrom-Json).version
  if (-not $version) { Fail "package version missing: $installedPackage" 1 }
  $metadata = [ordered]@{ version = $version; versionDir = "versions/$versionName"; source = $metadataSource; installedAt = [DateTime]::UtcNow.ToString('o') }
  if ($env:ELANOUS_INSTALL_OWNER -eq 'desktop-app') { $metadata.owner = 'desktop-app' }
  $metadata.channel = if ($releaseDirectory -and $version -match '^\d+\.\d+\.\d+$') { 'official' } else { 'dev' }
  $packedBuildPath = Join-Path $versionDirectory 'node_modules\elanous\src\version\packed-revision.json'
  $packedBuild = if (Test-Path -LiteralPath $packedBuildPath) { try { Read-Text $packedBuildPath | ConvertFrom-Json } catch { $null } } else { $null }
  if ($packedBuild -and $packedBuild.builtAt -gt 0 -and (-not $metadataCommit -or $packedBuild.commit -eq $metadataCommit)) {
    $metadata.builtAt = $packedBuild.builtAt
  }
  if (-not $metadataCommit -and $packedBuild -and $packedBuild.commit -cmatch '^[0-9a-f]{40}$') { $metadataCommit = $packedBuild.commit }
  if ($metadataCommit) { $metadata.commit = $metadataCommit }
  if (-not $NoModifyPath -and $profilePath) {
    # The block in the profile is a convenience, like the profile itself (Open-InstallerProfile): a profile that cannot be written - read-only, open
    # elsewhere, held by a policy - is said with its reason. The user PATH below is what a new shell reads, and that one still stops the install.
    $profileBefore = $null
    try {
      $profileBefore = Read-Text $profilePath
      if (-not $profileBefore.Contains($markerStart)) {
        if ($env:ELANOUS_TEST_FAIL_STEP -eq 'path-profile') { throw 'injected path-profile failure' }
        Add-Content -LiteralPath $profilePath -Value ("`r`n$markerStart`r`n$pathLine`r`n$markerEnd")
        $script:profileModifiedPath = $profilePath
        $script:profileContentBefore = $profileBefore
      }
    } catch {
      $profileReason = $_.Exception.Message
      # Half a block would break the person's next shell.
      try { if ($null -ne $profileBefore -and (Read-Text $profilePath) -cne $profileBefore) { [IO.File]::WriteAllText($profilePath, $profileBefore) } } catch { $profileReason += "; could not be put back: $($_.Exception.Message)" }
      [Console]::Out.WriteLine("WARN: PowerShell profile left as it was: $profilePath ($profileReason)")
    }
  }
  # The default execution policy (Restricted) skips $PROFILE in a new window - the user PATH is what a fresh shell sees.
  if (-not $NoModifyPath -and -not $env:ELANOUS_INSTALL_NO_USER_PATH) {
    $binDirectory = Join-Path $Prefix 'bin'
    try {
      $userPath = Get-ElanousUserPathValue
      if (-not (Test-ElanousUserPathHas $userPath $binDirectory)) {
        if ($env:ELANOUS_TEST_FAIL_STEP -eq 'path-user-env') { throw 'injected path-user-env failure' }
        $nextUserPath = if ($userPath.Raw) { $binDirectory + ';' + $userPath.Raw } else { $binDirectory }
        Set-ElanousUserPathValue @{ Exists = $true; Raw = $nextUserPath; Kind = $userPath.Kind }
        $script:previousUserPath = $userPath
        $script:userPathModified = $true
      }
    } catch {
      Fail "failed to update user PATH environment variable ($($_.Exception.Message))" 1
    }
  }

  $metadataJson = $metadata | ConvertTo-Json -Compress
  # The build folder keeps its own copy - `elanous --version` reads its own build's metadata after a rollback.
  $metadataJson | Set-Content -LiteralPath (Join-Path $versionDirectory 'install.json') -NoNewline
  try {
    $script:prefixInstallJsonModified = $true
    $metadataJson | Set-Content -LiteralPath (Join-Path $Prefix 'install.json') -NoNewline
  } catch {
    Fail "failed to write prefix install.json ($($_.Exception.Message))" 1
  }
  $asideToClean = @()
  if ($script:bunSwap -and $script:bunSwap.aside) { $asideToClean += [string]$script:bunSwap.aside }
  if ($script:elanousShimSwap -and $script:elanousShimSwap.aside) { $asideToClean += [string]$script:elanousShimSwap.aside }
  if ($script:elnShimSwap -and $script:elnShimSwap.aside) { $asideToClean += [string]$script:elnShimSwap.aside }
  try {
    Write-AsideCleanupManifest $Prefix $asideToClean
  } catch {
    Fail "failed to write aside cleanup manifest ($($_.Exception.Message))" 1
  }
  $script:installTxCommitted = $true
  if (-not $treeInstalled) {
    $cacheCleanupScript = @'
const fs = require("node:fs"), crypto = require("node:crypto"), path = require("node:path");
const [prefix, archive, ownedLock, isNew] = process.argv.slice(-4);
const file = path.join(prefix, "cache-archive-history.json"), temp = file + "." + process.pid, lock = file + ".lock";
let held = false;
try {
  const valid = v => typeof v === "string" && /^[0-9a-f]{128}$/.test(v);
  const digest = crypto.createHash("sha512").update(fs.readFileSync(archive)).digest("hex");
  fs.mkdirSync(lock);
  held = true;
  let existing = {};
  try {
    if (!fs.lstatSync(file).isFile()) throw new Error("history is not a regular file");
    existing = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) { if (e.code !== "ENOENT") throw e; }
  const previous = valid(existing.current) && existing.current !== digest ? existing.current : existing.previous;
  const history = { current: digest, ...(valid(previous) && previous !== digest ? { previous } : {}) };
  fs.writeFileSync(temp, JSON.stringify(history) + "\n", { mode: 0o600 });
  fs.renameSync(temp, file);
  if (ownedLock) {
    try {
      const root = path.join(prefix, "cache"), manifest = path.join(prefix, "owned-cache-entries.json");
      let entries = [];
      try {
        if (!fs.lstatSync(manifest).isFile()) throw new Error("manifest is not a regular file");
        const saved = JSON.parse(fs.readFileSync(manifest, "utf8"));
        if (saved.schema !== 1 || !Array.isArray(saved.entries)) throw new Error("invalid manifest");
        entries = saved.entries;
      } catch (e) { if (e.code !== "ENOENT") throw e; }
      if (entries.some(x => !x || !valid(x.digest) || !Number.isSafeInteger(x.dev) || !Number.isSafeInteger(x.ino) || !valid(x.packageHash))) throw new Error("invalid manifest entry");
      const entryPath = d => path.join(root, `@T@sha512-${d.slice(0, 32)}@@@1`);
      const inspect = d => {
        const dir = entryPath(d), st = fs.lstatSync(dir);
        if (!st.isDirectory()) throw new Error("not a directory");
        const packageFile = path.join(dir, "package.json");
        if (!fs.lstatSync(packageFile).isFile()) throw new Error("package metadata is not a regular file");
        const bytes = fs.readFileSync(packageFile), pkg = JSON.parse(bytes);
        if (pkg.name !== "elanous" || typeof pkg.version !== "string" || !pkg.version) throw new Error("unrecognized package");
        return { digest: d, dev: st.dev, ino: st.ino, packageHash: crypto.createHash("sha512").update(bytes).digest("hex") };
      };
      if (isNew === "1") {
        const entry = inspect(digest);
        entries = entries.filter(x => x.digest !== digest);
        entries.push(entry);
      }
      const save = () => {
        fs.writeFileSync(manifest + "." + process.pid, JSON.stringify({ schema: 1, entries }) + "\n", { mode: 0o600 });
        fs.renameSync(manifest + "." + process.pid, manifest);
      };
      save();
      const kept = [];
      for (const entry of entries) {
        if (entry.digest.slice(0, 32) === history.current.slice(0, 32) || (history.previous && entry.digest.slice(0, 32) === history.previous.slice(0, 32))) { kept.push(entry); continue; }
        try {
          const observed = inspect(entry.digest);
          if (observed.dev !== entry.dev || observed.ino !== entry.ino || observed.packageHash !== entry.packageHash) throw new Error("entry identity changed");
          fs.rmSync(entryPath(entry.digest), { recursive: true });
        } catch (e) {
          console.error(`Could not remove owned cache entry ${entryPath(entry.digest)}: ${e.message}`);
          kept.push(entry);
        }
      }
      entries = kept;
      save();
    } catch (e) { console.error(`Could not clean private cache: ${e.message}`); }
  }
} catch (e) {
  console.error(`Could not record cache archive history: ${e.message}`);
} finally {
  try { fs.rmSync(temp, { force: true }); } catch {}
  if (held) try { fs.rmdirSync(lock); } catch {}
}
'@
    $cacheInspectScript = @'
const fs = require("node:fs"), path = require("node:path");
const root = process.argv.at(-1);
let names;
try { names = fs.readdirSync(root); } catch (e) {
  if (e.code !== "ENOENT") console.error(`Could not inspect Bun cache ${root}: ${e.message}`);
  process.exit(0);
}
for (const name of names) {
  if (!name.startsWith("@T@")) continue;
  const entry = path.join(root, name);
  try {
    if (!fs.lstatSync(entry).isDirectory()) throw new Error("not a directory");
    const pkg = JSON.parse(fs.readFileSync(path.join(entry, "package.json"), "utf8"));
    if (typeof pkg.name !== "string" || !pkg.name || typeof pkg.version !== "string" || !pkg.version) throw new Error("missing package identity");
  } catch { console.error(`Unrecognized Bun cache entry retained: ${entry}`); }
}
'@
    $activeCacheDir = if ($env:BUN_INSTALL_CACHE_DIR) { $env:BUN_INSTALL_CACHE_DIR } else { Join-Path (Join-Path (Resolve-InstallerUserHome) '.bun') 'install\cache' }
    try { & $bunPath -e $cacheCleanupScript $Prefix $installTarball ([string]$script:ownedCacheLock) $ownedCacheNew } catch { [Console]::Error.WriteLine('Could not record cache archive history.') }
    try { & $bunPath -e $cacheInspectScript $activeCacheDir } catch { [Console]::Error.WriteLine('Could not inspect Bun cache.') }
  }
  # What an interrupted install left behind goes last: removing it first held a second try up for two minutes.
  Get-ChildItem -LiteralPath $versionsDirectory -Directory -Force -ErrorAction SilentlyContinue | Where-Object {
    $_.Name -cmatch '^p-[0-9a-f]{8}$' -and -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $_.LastWriteTimeUtc -lt [DateTime]::UtcNow.AddMinutes(-30)
  } | ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
  $installedMessage = Say 'Installed elanous {0} at {1}' 'elanous {0} \uc744(\ub97c) \uc124\uce58\ud588\uc2b5\ub2c8\ub2e4: {1}'
  Write-Output ($installedMessage -f $version, $shimPath)
  Write-Output ("ELN command: {0}" -f $elnShim)
  Write-Output ("ELN available on current PATH: {0}" -f $elnOnPath)
  $bootstrapped = if ($bootstrappedBun) { 'bun' } else { 'none' }
  $missing = if ($missingGit -and -not $isCheckout) { 'git(next step)' } else { 'none' }
  Write-Output "$(Say 'Install summary' '\uc124\uce58 \uc694\uc57d'): bootstrapped: $bootstrapped; missing: $missing"
  Write-Output (Say 'Next:' '\ub2e4\uc74c:')
  if (-not $NoModifyPath) { Write-Output (Say '  Open a new PowerShell window to use elanous on PATH.' '  elanous \uc744 PATH \uc5d0\uc11c \uc4f0\ub824\uba74 \uc0c8 PowerShell \ucc3d\uc744 \uc5ec\uc138\uc694.') }
  else { Write-Output "$(Say '  Run:' '  \uc2e4\ud589:') $shimPath" }
  if ($missing -ne 'none') {
    Write-Output '  Install Git for Windows from https://git-scm.com/download/win, then reopen PowerShell and run: git --version'
  }
} finally {
  if (-not $script:installTxCommitted) { Invoke-InstallRollback }
  # After the rollback has written its lines, so that these stay the last ones a person reads.
  # `eln update` shows a person only what a failed install wrote to stderr, so a caller that reads the two streams gets it on both.
  if ($script:lastWords) {
    # A program that reads us reads UTF-8, and the console of a Korean PC writes code page 949: the Korean words arrived broken.
    $bytes = [Text.Encoding]::UTF8.GetBytes($script:lastWords + [Environment]::NewLine)
    if ([Console]::IsOutputRedirected) { [Console]::Out.Flush(); $out = [Console]::OpenStandardOutput(); $out.Write($bytes, 0, $bytes.Length); $out.Flush() }
    else { [Console]::Out.WriteLine($script:lastWords) }
    if ([Console]::IsErrorRedirected) { [Console]::Error.Flush(); $err = [Console]::OpenStandardError(); $err.Write($bytes, 0, $bytes.Length); $err.Flush() }
  }
  if ($tempDirectory) { Remove-Item -LiteralPath $tempDirectory -Recurse -Force -ErrorAction SilentlyContinue }
  if ($script:ownedCacheLock) { Remove-Item -LiteralPath $script:ownedCacheLock -Force -ErrorAction SilentlyContinue }
  $env:BUN_INSTALL_CACHE_DIR = $script:callerCacheDir
}
} finally {
  if ($PSVersionTable.PSEdition -eq 'Desktop') { $env:PSModulePath = $installerModulePath }
}
