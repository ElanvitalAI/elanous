# Elanous Windows lab setup kit - prepares a Windows PC before a class, using only Microsoft-signed tools
# (wsl.exe, winget, built-in PowerShell), so Smart App Control never sees an unsigned program of ours.
# ASCII only: Windows PowerShell 5.1 reads a BOM-less script in the system ANSI code page.
#
# Setup (administrator PowerShell, once; Windows restarts once and setup continues by itself after sign-in):
#   irm https://raw.githubusercontent.com/ElanvitalAI/elanous/main/scripts/windows-setup.ps1 | iex
#   (from CMD or PowerShell alike: powershell -NoProfile -ExecutionPolicy Bypass -Command "irm <url> | iex")
# Check only (any PowerShell or CMD, no administrator needed - the class-day step):
#   powershell -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create((irm <url>))) check"
#
# What it does, every step idempotent (it measures first, then acts only on what is missing):
#   1 preflight     PowerShell 7 (winget Microsoft.PowerShell, measured first), then - only when WSL or Ubuntu is missing -
#                   free disk space, Windows build, CPU virtualization, WSL policy, administrator rights
#   2 wsl           wsl --install --no-distribution (admin) -> confirm restart -> a sign-in task resumes this script
#   3 ubuntu        wsl --install -d Ubuntu --no-launch (registered for the signed-in user, root only)
#   4 linux-user    a Linux user named after the Windows user, passwordless sudo, systemd, default user
#   5 base-tools    as root inside Ubuntu: git curl build-essential python3-venv unzip, Node.js latest LTS (NodeSource setup_lts.x)
#   6 codex-cli     npm install -g @openai/codex inside Ubuntu
#   7 elanous       install.sh -> elanous setup --yes -> eln nexus install --systemd-user
#   8 check         three lines (Elanous / Codex / Claude) plus the base, and one line to send to IT when blocked
# Codex and Claude desktop apps are installed by the person from the official pages (the class guide); this kit
# only checks them. The `apps` argument (or ELANOUS_KIT_INSTALL_APPS=1) also installs them with winget - measured
# 12-02 on a bare Windows 11: Git.Git and Anthropic.Claude from the winget source, Codex (9PLM9XGG6VKS) from msstore
# after `winget settings --enable BypassCertificatePinningForMicrosoftStore` (the fresh msstore source failed pinning).
#
# Environment knobs: ELANOUS_KIT_MODE (setup|check) - ELANOUS_KIT_URL (where the resume task re-downloads this script)
# ELANOUS_WSL_DISTRO (default Ubuntu) - ELANOUS_KIT_NO_RESTART=1 (do not restart; print the instruction instead)
# ELANOUS_KIT_SKIP_ELANOUS=1 (common base only) - ELANOUS_KIT_INSTALL_APPS=1 - ELANOUS_KIT_SKIP_PWSH=1 - ELANOUS_KIT_MIN_FREE_GB (default 8)
# check.json (beside the log) carries rows WSL/Ubuntu/PowerShell/Elanous/Tools/SignIn and `blocked` codes (keys of $it) for the desktop.
# The desktop app stages its own release in <state folder>\cli-source.txt (version=, installer=, tarball= as WSL paths;
# DESKTOP-WIN-BUNDLED-CLI): step 6 installs that package (install.sh --source), raises an older installed CLI to it and
# leaves a newer one alone. Without that file step 6 installs the latest public release, as before.

function Invoke-ElanousWindowsSetup([string] $Mode) {
  $ErrorActionPreference = 'Continue'
  # Run from a file (the desktop app writes it to the state folder): the resume after the restart runs this same file.
  $kitFile = $PSCommandPath
  $ProgressPreference = 'SilentlyContinue'
  $kitUrl = if ($env:ELANOUS_KIT_URL) { $env:ELANOUS_KIT_URL } else { 'https://raw.githubusercontent.com/ElanvitalAI/elanous/main/scripts/windows-setup.ps1' }
  $installShUrl = 'https://github.com/ElanvitalAI/elanous/releases/latest/download/install.sh'
  $distro = if ($env:ELANOUS_WSL_DISTRO) { $env:ELANOUS_WSL_DISTRO } else { 'Ubuntu' }
  $mode = if ($Mode -eq 'check' -or $env:ELANOUS_KIT_MODE -eq 'check') { 'check' } else { 'setup' }
  # `... ))) apps` = setup that also installs Git for Windows and the Codex and Claude desktop apps with winget.
  if ($Mode -eq 'apps') { $env:ELANOUS_KIT_INSTALL_APPS = '1' }
  $taskName = 'ElanousSetupResume'
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $isSystem = $identity.IsSystem
  $isAdmin = ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  $stateRoot = if ($isSystem) { $env:ProgramData } elseif ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { $env:TEMP }
  $stateDir = Join-Path $stateRoot 'Elanous\setup-kit'
  New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
  $logPath = Join-Path $stateDir 'setup.log'
  # wsl.exe prints UTF-16 by default; UTF-8 keeps the captured text readable.
  $env:WSL_UTF8 = '1'

  function Log([string] $Text) {
    $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Text
    Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue
  }
  function Say([string] $Text) { Write-Host $Text; Log $Text }
  function Step([string] $Text) { Write-Host ''; Write-Host ('== ' + $Text) -ForegroundColor Cyan; Log ('== ' + $Text) }

  # Native tools can append UTF-8 and the Windows ANSI code page to the same captured stream.
  function Read-NativeText([string] $Path) {
    try { $bytes = [IO.File]::ReadAllBytes($Path) } catch { return '' }
    $utf8 = New-Object System.Text.UTF8Encoding -ArgumentList $false, $true
    $ansi = [Text.Encoding]::GetEncoding([cultureinfo]::CurrentCulture.TextInfo.ANSICodePage)
    $result = New-Object System.Text.StringBuilder
    $line = New-Object System.IO.MemoryStream
    try {
      foreach ($byte in $bytes) {
        if ($byte -eq 10) {
          try { $text = $utf8.GetString($line.ToArray()) } catch { $text = $ansi.GetString($line.ToArray()) }
          [void]$result.Append($text).Append("`n")
          $line.SetLength(0)
        } else { $line.WriteByte($byte) }
      }
      try { $text = $utf8.GetString($line.ToArray()) } catch { $text = $ansi.GetString($line.ToArray()) }
      [void]$result.Append($text)
      return $result.ToString().TrimStart([char]0xfeff)
    } finally { $line.Dispose() }
  }

  # Run a native program with a timeout; stdout and stderr are captured to files (no PowerShell quoting of output).
  # -Console keeps this window's stdin: `wsl --install` given an empty stdin only turned the features on and never
  # installed the WSL package, so every restart found WSL missing again (12-02 bare VM restart loop).
  function Run([string] $File, [string[]] $Arguments, [int] $TimeoutSec = 600, [switch] $Console) {
    $out = Join-Path $stateDir 'last.out'
    $err = Join-Path $stateDir 'last.err'
    # An empty stdin: the WSL stub on a fresh Windows otherwise waits for "press any key".
    $in = Join-Path $stateDir 'empty.in'
    Remove-Item -LiteralPath $out, $err -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path -LiteralPath $in)) { Set-Content -LiteralPath $in -Value '' -NoNewline }
    Log ("run: {0} {1}" -f $File, ($Arguments -join ' '))
    try {
      $quoted = @($Arguments | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } })
      $process = if ($Console) {
        Start-Process -FilePath $File -ArgumentList $quoted -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
      } else {
        Start-Process -FilePath $File -ArgumentList $quoted -NoNewWindow -PassThru -RedirectStandardInput $in -RedirectStandardOutput $out -RedirectStandardError $err
      }
      # Windows PowerShell 5.1 reports no ExitCode for a Start-Process object unless its handle was read while it ran.
      $null = $process.Handle
    } catch {
      Log "  cannot start: $($_.Exception.Message)"
      return [pscustomobject]@{ Code = $null; Out = ''; Err = $_.Exception.Message }
    }
    # A dot every 15 seconds while a setup step runs, so a long download never looks like a frozen window (12-03 clean VM).
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    $dots = $false
    while (-not $process.WaitForExit(15000)) {
      if ((Get-Date) -gt $deadline) {
        if ($dots) { Write-Host '' }
        try { $process.Kill() } catch { }
        Log "  timeout after $TimeoutSec s"
        return [pscustomobject]@{ Code = -1; Out = (Get-Content -LiteralPath $out -Raw -ErrorAction SilentlyContinue); Err = "timed out after $TimeoutSec seconds" }
      }
      if ($script:ElanousKitProgress) { Write-Host -NoNewline '.'; $dots = $true }
    }
    if ($dots) { Write-Host '' }
    $process.WaitForExit()
    $o = Read-NativeText $out
    $e = Read-NativeText $err
    $o = $o -replace "`0", ''
    $e = $e -replace "`0", ''
    Log ("  exit {0}" -f $process.ExitCode)
    if ($o.Trim()) { Log ('  out: ' + ($o.Trim() -replace '\s+', ' ')) }
    if ($e.Trim()) { Log ('  err: ' + ($e.Trim() -replace '\s+', ' ')) }
    return [pscustomobject]@{ Code = $process.ExitCode; Out = $o; Err = $e }
  }

  # A bash script travels as base64 so no quote or newline ever goes through Windows argument parsing.
  function Bash([string] $User, [string] $Script, [int] $TimeoutSec = 1800) {
    $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($Script -replace "`r", '')))
    return Run 'wsl.exe' @('-d', $distro, '-u', $User, '--exec', 'bash', '-c', "echo $encoded | base64 -d | bash") $TimeoutSec
  }

  # The desktop app's own CLI release (cli-source.txt beside the log), or $null.
  function Read-CliSource {
    $path = Join-Path $stateDir 'cli-source.txt'
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    $map = @{}
    foreach ($line in (Get-Content -LiteralPath $path -Encoding UTF8 -ErrorAction SilentlyContinue)) {
      $i = $line.IndexOf('=')
      if ($i -gt 0) { $map[$line.Substring(0, $i).Trim()] = $line.Substring($i + 1).Trim() }
    }
    if (-not $map['version'] -or -not $map['installer'] -or -not $map['tarball']) { return $null }
    return $map
  }
  # One single-quoted bash word.
  function ShWord([string] $Text) { return "'" + ($Text -replace "'", "'\''") + "'" }

  function Short([object] $Result) {
    $text = ('{0} {1}' -f $Result.Err, $Result.Out).Trim() -replace '\s+', ' '
    if ($text.Length -gt 240) { $text = $text.Substring($text.Length - 240) }
    return $text
  }

  function VirtualizationBlocked([string] $Text) {
    return $Text -match 'HCS_E_HYPERV_NOT_INSTALLED|0x80370102|virtualization|Virtual Machine Platform'
  }

  $it = @{
    admin = 'Please let me run the Elanous lab setup as a local administrator once (or run it for me in an administrator PowerShell): irm https://raw.githubusercontent.com/ElanvitalAI/elanous/main/scripts/windows-setup.ps1 | iex'
    virtualization = 'Please turn on CPU virtualization (Intel VT-x / AMD-V or SVM) in this PC''s BIOS/UEFI so WSL 2 can run.'
    policy = 'Please allow WSL on this PC: the policy HKLM\SOFTWARE\Policies\WSL\AllowWSL is set to 0.'
    build = 'Please update this PC to Windows 11 (or Windows 10 version 2004, build 19041, or later) so WSL 2 can be installed.'
    network = 'Please allow this PC to reach github.com, raw.githubusercontent.com, deb.nodesource.com, registry.npmjs.org and archive.ubuntu.com over HTTPS.'
    disk = 'Please free up disk space on the drive that holds your user profile: WSL, Ubuntu and the tools need about {0} GB free.'
    restarts = 'Please check that WSL can be installed on this PC (wsl --install, then wsl --version) - it stayed missing after two restarts.'
    winget = 'Please allow App Installer (winget) on this PC, or install PowerShell 7 from https://aka.ms/powershell (Microsoft.PowerShell).'
    ubuntu = 'The Ubuntu that was already on this PC was left as it is. Please open it once and check that it starts with an ordinary Linux user (not root; small letters, digits, _ or -), then run the setup again.'
    drives = 'Ubuntu does not show the Windows drives under /mnt, where Elanous reads its files. Take root and enabled out of [automount] in /etc/wsl.conf, run wsl --shutdown, then run the setup again.'
  }
  # Free space the WSL steps need on the system drive (Ubuntu download and unpack, base tools, Elanous).
  $minFreeGb = 8
  if ($env:ELANOUS_KIT_MIN_FREE_GB -match '^\d+$') { $minFreeGb = [int]$env:ELANOUS_KIT_MIN_FREE_GB }
  $it.disk = $it.disk -f $minFreeGb

  # ---- probes -------------------------------------------------------------------------------------------------
  function Get-WslReady {
    $version = Run 'wsl.exe' @('--version') 60
    return ($version.Code -eq 0)
  }
  function Get-Distros {
    $list = Run 'wsl.exe' @('-l', '-v') 60
    $rows = @()
    if ($list.Code -ne 0) { return $rows }
    foreach ($line in ($list.Out -split "`r?`n" | Select-Object -Skip 1)) {
      $isDefault = $line.TrimStart().StartsWith('*')
      $fields = @(($line.Trim() -replace '^\*\s*', '') -split '\s{2,}|\s+' | Where-Object { $_ })
      if ($fields.Count -lt 3) { continue }
      $name = $fields[0]; $version = $fields[$fields.Count - 1]
      if ($name -like 'docker-desktop*' -or $version -notmatch '^[12]$') { continue }
      $rows += [pscustomobject]@{ Name = $name; Default = $isDefault; Version = [int]$version }
    }
    return $rows
  }
  function Find-Distro {
    return @(Get-Distros | Where-Object { $_.Name -ieq $distro }) | Select-Object -First 1
  }
  # The Ubuntu of the person is never taken for a new one. `wsl -l -v` ends with an error both when it fails and when there is
  # no distribution at all, so Windows' own list (this account's registry) decides: its key name is the GUID of one
  # registration. '' = not there, $null = the list could not be read.
  function Get-DistroId {
    $list = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss'
    try {
      if (-not (Test-Path $list)) { return '' }
      foreach ($key in @(Get-ChildItem -LiteralPath $list -ErrorAction Stop)) {
        if ((Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction Stop).DistributionName -ieq $distro) { return [string]$key.PSChildName }
      }
      return ''
    } catch { Log "WSL list in the registry not read: $($_.Exception.Message)"; return $null }
  }
  # The Ubuntu this kit installed itself: its GUID, kept beside the log, so it still counts after the Windows restart.
  # An Ubuntu that is removed and installed again has another GUID and is the person's.
  function Test-OwnDistro([string] $Id) {
    $kept = "$(Get-Content -LiteralPath (Join-Path $stateDir 'own-distro.txt') -TotalCount 1 -ErrorAction SilentlyContinue)".Trim()
    return [bool]($Id -and $kept -eq $Id)
  }
  function Stop-OnUbuntu([string] $Why, [string] $Hint = $it.ubuntu) {
    $script:ElanousKitBlocked += $Hint
    Say "$Why - stopping here."
    Invoke-Check
  }
  # Windows reports a pending restart here after the WSL features are turned on. It is read only right after this
  # script enabled them, or when WSL fails to start - so an unrelated pending Windows Update never loops restarts.
  function Get-RebootPending {
    return (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending')
  }
  function Get-LinuxUserName {
    $name = ([string]$env:USERNAME).ToLowerInvariant() -replace '[^a-z0-9_-]', ''
    if ($name -notmatch '^[a-z_][a-z0-9_-]{0,31}$' -or $name -eq 'root') { $name = 'student' }
    return $name
  }

  function Test-Winget {
    if (Get-Command winget.exe -ErrorAction SilentlyContinue) { return $true }
    # A fresh Windows 11 registers App Installer (winget) only after the first sign-in finishes; ask for it now.
    try { Add-AppxPackage -RegisterByFamilyName -MainPackage Microsoft.DesktopAppInstaller_8wekyb3d8bbwe -ErrorAction Stop } catch { }
    return [bool](Get-Command winget.exe -ErrorAction SilentlyContinue)
  }

  # ---- Windows desktop apps (checked; installed only with ELANOUS_KIT_INSTALL_APPS=1) ---------------------------
  function Find-App([string[]] $Patterns) {
    foreach ($pattern in $Patterns) {
      $package = Get-AppxPackage -Name $pattern -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($package) { return ('{0} {1}' -f $package.Name, $package.Version) }
    }
    $uninstallRoots = @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*')
    foreach ($pattern in $Patterns) {
      $entry = Get-ItemProperty $uninstallRoots -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like $pattern } | Select-Object -First 1
      if ($entry) { return ('{0} {1}' -f $entry.DisplayName, $entry.DisplayVersion) }
    }
    return $null
  }
  function Find-CodexApp { return Find-App @('OpenAI.Codex*', '*OpenAI.ChatGPT*', 'OpenAI.*', 'Codex*', 'ChatGPT*') }
  function Find-ClaudeApp {
    $found = Find-App @('Claude*', 'AnthropicPBC.Claude*', '*Anthropic*Claude*')
    if ($found) { return $found }
    # The Claude installer returns before it registers itself (12-02: "Successfully installed", then not in the list 2 s later).
    $exe = Join-Path $env:LOCALAPPDATA 'AnthropicClaude\claude.exe'
    if (Test-Path -LiteralPath $exe) { return "Claude ($exe)" }
    return $null
  }
  function Find-GitForWindows {
    foreach ($candidate in @("$env:ProgramFiles\Git\cmd\git.exe", "$env:LOCALAPPDATA\Programs\Git\cmd\git.exe")) {
      if (Test-Path -LiteralPath $candidate) { return $candidate }
    }
    $onPath = Get-Command git.exe -ErrorAction SilentlyContinue
    if ($onPath) { return $onPath.Source }
    return $null
  }
  function Install-WithWinget([string] $Id, [string[]] $Extra) {
    if (-not (Test-Winget)) { return 'winget is not available yet' }
    # A fresh Windows has never opened the winget sources: "Failed when opening source(s)" until they are refreshed (12-02).
    if (-not $script:ElanousKitWingetReady) {
      $refresh = Run 'winget.exe' @('source', 'update', '--disable-interactivity') 600
      if ($refresh.Code -ne 0) { Run 'winget.exe' @('source', 'reset', '--force', '--disable-interactivity') 600 | Out-Null; Run 'winget.exe' @('source', 'update', '--disable-interactivity') 600 | Out-Null }
      # 12-02 bare VM: the msstore source failed certificate pinning (0x8a15005e) on a fresh Windows 11.
      if ($isAdmin) { Run 'winget.exe' @('settings', '--enable', 'BypassCertificatePinningForMicrosoftStore') 120 | Out-Null }
      $script:ElanousKitWingetReady = $true
    }
    $result = Run 'winget.exe' (@('install', '--id', $Id, '-e', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity') + $Extra) 1800
    if ($result.Code -eq 0) { return $null }
    foreach ($line in ($result.Err -split "`r?`n")) { if ($line.Length) { Say $line } }
    return "winget exit $($result.Code)"
  }

  # ---- PowerShell 7 (DESKTOP-WIN-ENV-AUTOSETUP) -------------------------------------------------------------------
  # Free space in GB on the volume WSL installs to (its disks live under %LOCALAPPDATA%), or -1 when unknown.
  function Get-FreeGb {
    # DriveInfo: a nested Windows PowerShell 5.1 read the PS drive's Free as empty, i.e. '0 GB free' (12-14 test PC).
    try {
      $root = $null
      if ($env:LOCALAPPDATA) { $root = [IO.Path]::GetPathRoot($env:LOCALAPPDATA) }
      if (-not $root) { $root = ([string]$env:SystemDrive).TrimEnd('\') + '\' }
      $free = (New-Object System.IO.DriveInfo -ArgumentList $root).AvailableFreeSpace
      if ($null -eq $free -or $free -lt 0) { return -1 }
      return [math]::Floor($free / 1GB)
    } catch { return -1 }
  }
  # Installed PowerShell 7 as 'PowerShell 7.x.y (where)', or $null. MSI installs land in Program Files; the winget package
  # Microsoft.PowerShell is an MSIX (measured 12-14: 7.7.1, msixbundle, installs for the signed-in user without UAC).
  function Find-PowerShell7 {
    # Guards keep the measure quiet where these do not exist (the restart test harness may run under pwsh off Windows).
    $msi = if ($env:ProgramFiles) { Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe' } else { $null }
    if ($msi -and (Test-Path -LiteralPath $msi)) { return ('PowerShell {0} ({1})' -f (Get-Item -LiteralPath $msi).VersionInfo.ProductVersion, $msi) }
    # Windows PowerShell 5.1 gives the package Version as a string (12-14 test PC: installed 7.7.1, read as missing).
    $package = if (-not (Get-Command Get-AppxPackage -ErrorAction SilentlyContinue)) { $null } else { Get-AppxPackage -Name 'Microsoft.PowerShell' -ErrorAction SilentlyContinue | Where-Object { (Get-VersionOrNull $_.Version) } | Sort-Object { Get-VersionOrNull $_.Version } -Descending | Select-Object -First 1 }
    if ($package -and (Get-VersionOrNull $package.Version).Major -ge 7) { return ('PowerShell {0} (Microsoft Store package)' -f $package.Version) }
    $onPath = Get-Command pwsh.exe -ErrorAction SilentlyContinue
    if ($onPath) {
      # Ask pwsh itself: the MSIX app execution alias reports 0.0.0.0 and a file version need not be the runtime version.
      $v = $null
      try { $v = Get-VersionOrNull ([string](& $onPath.Source -NoLogo -NoProfile -NonInteractive -Command '$PSVersionTable.PSVersion.ToString()' 2>$null | Select-Object -Last 1)) } catch { }
      if ($v -and $v.Major -ge 7) { return ('PowerShell {0} ({1})' -f $v, $onPath.Source) }
    }
    return $null
  }
  function Get-VersionOrNull([string] $Text) {
    $m = [regex]::Match([string]$Text, '\d+(\.\d+){1,3}')
    if ($m.Success) { try { return [version]$m.Value } catch { } }
    return $null
  }
  # Measure first; install only when missing; one retry before the guidance line (the desktop shows it in the check table).
  function Install-PowerShell7 {
    $found = Find-PowerShell7
    if ($found) { Say "PowerShell 7 is ready: $found"; return }
    if ($env:ELANOUS_KIT_SKIP_PWSH -eq '1') { Say 'PowerShell 7: skipped (ELANOUS_KIT_SKIP_PWSH=1).'; return }
    Say 'Installing PowerShell 7...'
    $problem = $null
    for ($attempt = 1; $attempt -le 2; $attempt++) {
      $problem = Install-WithWinget 'Microsoft.PowerShell' @('-s', 'winget')
      $found = Find-PowerShell7
      if ($found) { Say "PowerShell 7 is ready: $found"; return }
      if (-not $problem) { $problem = 'installed but pwsh.exe was not found' }
      Log "powershell 7 attempt $attempt failed: $problem"
    }
    $script:ElanousKitBlocked += $it.winget
    Say "PowerShell 7 could not be installed ($problem) - setup goes on without it."
  }

  # ---- check ----------------------------------------------------------------------------------------------------
  function Invoke-Check {
    $script:ElanousKitProgress = $false
    Step 'Check'
    # The desktop waits for check.json once it sees this line (the file follows, whole, with complete = true).
    Log 'check begins'
    $rows = [ordered]@{}
    $base = @()
    $itLines = @()
    $found = Find-Distro
    $linux = $null
    $wslNow = Get-WslReady
    # DESKTOP-WIN-ENV-AUTOSETUP: the environment rows first - the desktop draws WSL, Ubuntu, PowerShell and Elanous as its final table.
    $rows.WSL = if ($wslNow) { @('OK', 'WSL 2 is installed') } else { @('FAIL', 'WSL 2 is not installed') }
    $rows.Ubuntu = @('FAIL', "$distro is not installed")
    $rows.PowerShell = @('FAIL', 'PowerShell 7 is not installed')
    $pwsh = Find-PowerShell7
    if ($pwsh) { $rows.PowerShell = @('OK', $pwsh) }
    if (-not $wslNow) {
      $base += 'WSL 2: missing'
    } elseif (-not $found) {
      $base += "WSL 2: ready, $distro missing"
    } else {
      $probe = Bash 'root' @'
u=$(awk -F= '/^[[:space:]]*default[[:space:]]*=/{gsub(/[[:space:]]/,"",$2); print $2}' /etc/wsl.conf 2>/dev/null | tail -n 1)
[ -n "$u" ] || u=$(getent passwd 1000 | cut -d: -f1)
echo "user=${u:-root}"
echo "git=$(git --version 2>/dev/null | awk '{print $3}')"
echo "node=$(node --version 2>/dev/null)"
echo "npm=$(npm --version 2>/dev/null)"
echo "venv=$(python3 -c 'import venv, ensurepip; print("ok")' 2>/dev/null)"
echo "codex=$(su - "${u:-root}" -c 'codex --version' 2>/dev/null | head -n 1)"
echo "agy=$(su - "${u:-root}" -c 'agy --version' 2>/dev/null | head -n 1)"
echo "arch=$(uname -m)"
# Sign-in evidence per subscription (files only, never their contents): ChatGPT/Codex, Claude, Google (Gemini/agy).
h=$(getent passwd "${u:-root}" | cut -d: -f6)
# An old CLI can print provider names even when no one is signed in.
e=$(su - "${u:-root}" -c 'eln login status --json --refresh' 2>/dev/null) ||
  e=$(su - "${u:-root}" -c 'eln login status --json' 2>/dev/null) || e=""
providers=$(printf '%s' "$e" | python3 -c '
import json, sys
rows = json.load(sys.stdin)
if not isinstance(rows, list) or not all(
    isinstance(r, dict) and isinstance(r.get("provider"), str) and
    isinstance(r.get("signedIn"), bool)
    for r in rows
):
    sys.exit(1)
signed = {r["provider"].split(":", 1)[0] for r in rows if r["signedIn"]}
print("openai-codex" in signed, bool(signed & {"anthropic", "claude"}),
      bool(signed & {"google", "gemini", "antigravity"}))
' 2>/dev/null) && echo "elnstatus=known" || { providers=""; echo "elnstatus=unknown"; }
read -r codexIn claudeIn googleIn <<FLAGS
$providers
FLAGS
s=""
{ su - "${u:-root}" -c 'codex login status' >/dev/null 2>&1 || [ "$codexIn" = True ]; } && s="ChatGPT(Codex)"
{ [ -s "$h/.claude/.credentials.json" ] || [ "$claudeIn" = True ]; } && s="$s Claude"
{ ls "$h"/.gemini/*oauth* "$h"/.gemini/google_accounts.json "$h"/.antigravity/*cred* 2>/dev/null | grep -q . ||
  [ "$googleIn" = True ]; } && s="$s Google(Gemini)"
echo "signedin=${s# }"
if [ -n "$s" ]; then echo "signinstatus=OK"; else echo "signinstatus=FAIL"; fi
echo "systemd=$(systemctl is-system-running 2>/dev/null)"
'@ 180
      $linux = @{}
      foreach ($line in ($probe.Out -split "`r?`n")) { if ($line -match '^(\w+)=(.*)$') { $linux[$Matches[1]] = $Matches[2].Trim() } }
      $rows.Ubuntu = if ($linux.user -and $linux.user -ne 'root') { @('OK', ('{0} (WSL {1}), Linux user {2}' -f $found.Name, $found.Version, $linux.user)) } else { @('FAIL', ('{0} has no Linux user yet' -f $found.Name)) }
      $base += ('WSL 2: {0} (WSL {1}), Linux user {2}, systemd {3}' -f $found.Name, $found.Version, $linux.user, $linux.systemd)
      $base += ('git {0} - node {1} - npm {2} - python3-venv {3} - codex CLI {4}' -f (
        $(if ($linux.git) { $linux.git } else { 'MISSING' }), $(if ($linux.node) { $linux.node } else { 'MISSING' }),
        $(if ($linux.npm) { $linux.npm } else { 'MISSING' }), $(if ($linux.venv) { 'ok' } else { 'MISSING' }),
        $(if ($linux.codex) { $linux.codex } else { 'MISSING' })))
    }
    $gitWindows = Find-GitForWindows
    $base += ('Git for Windows: {0}' -f $(if ($gitWindows) { $gitWindows } else { 'not installed (optional: Codex review panel, Claude worktree sessions)' }))

    # Elanous: the Nexus inside WSL answers its health document.
    if ($env:ELANOUS_KIT_SKIP_ELANOUS -eq '1') {
      $rows.Elanous = @('SKIP', 'skipped by ELANOUS_KIT_SKIP_ELANOUS=1')
    } elseif (-not $found -or -not $linux -or $linux.user -eq 'root') {
      $rows.Elanous = @('FAIL', 'Ubuntu in WSL is not ready yet - run the setup line again')
    } else {
      $health = Bash $linux.user @'
export PATH="$HOME/.local/share/elanous/bin:$PATH"
cd ~
command -v eln >/dev/null 2>&1 || { echo "state=not-installed"; exit 0; }
url=$(eln nexus show --json 2>/dev/null | python3 -c 'import json,sys; d=json.load(sys.stdin); print(((d.get("urls") or {}).get("rest") or {}).get("loopback") or "")' 2>/dev/null)
if [ -z "$url" ]; then systemctl --user start elanous-nexus.service 2>/dev/null; sleep 5; url=$(eln nexus show --json 2>/dev/null | python3 -c 'import json,sys; d=json.load(sys.stdin); print(((d.get("urls") or {}).get("rest") or {}).get("loopback") or "")' 2>/dev/null); fi
[ -n "$url" ] || { echo "state=not-running"; exit 0; }
body=$(curl -fsS --max-time 5 "${url%/}/health" 2>/dev/null || curl -fsS --max-time 5 "${url%/v1/}/v1/health" 2>/dev/null)
ver=$(printf '%s' "$body" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d.get("nexusVersion","") if d.get("ok") else "")' 2>/dev/null)
echo "url=$url"
echo "version=$ver"
'@ 120
      $h = @{}
      foreach ($line in ($health.Out -split "`r?`n")) { if ($line -match '^(\w+)=(.*)$') { $h[$Matches[1]] = $Matches[2].Trim() } }
      if ($h.version) { $rows.Elanous = @('OK', ('Nexus {0} answers at {1}' -f $h.version, $h.url)) }
      elseif ($h.state -eq 'not-installed') { $rows.Elanous = @('FAIL', 'Elanous is not installed in WSL - run the setup line again') }
      else { $rows.Elanous = @('FAIL', ('Elanous is installed but its service does not answer ({0}) - see {1}' -f $(if ($h.state) { $h.state } else { 'no health' }), $logPath)) }
    }

    # Two work places: the Windows desktop apps (Codex/ChatGPT, Claude) and the Ubuntu window (eln, codex, agy).
    # Everything is installed whatever the person subscribes to; only the sign-in line asks for one subscription.
    $missing = @()
    $codexApp = Find-CodexApp
    $claudeApp = Find-ClaudeApp
    if (-not $codexApp) { $missing += 'Codex app (https://developers.openai.com/codex/app/windows)' }
    if (-not $claudeApp) { $missing += 'Claude app (https://claude.ai/download)' }
    if (-not ($linux -and $linux.codex)) { $missing += 'Codex CLI in Ubuntu (run the setup line again)' }
    $agyArm = $linux -and $linux.arch -and $linux.arch -ne 'x86_64'
    if (-not $agyArm -and -not ($linux -and $linux.agy)) { $missing += 'agy in Ubuntu (run the setup line again)' }
    $rows.Tools = if ($missing.Count -eq 0) { @('OK', 'Codex app + Claude app on Windows; codex + agy + eln in Ubuntu') } else { @('FAIL', ('missing: ' + ($missing -join '; '))) }
    $signed = if ($linux) { [string]$linux.signedin } else { '' }
    $signInText = @{
      en = @{ unknown = 'Sign-in unknown - update eln in Ubuntu and check again'; out = 'Not signed in - open Ubuntu, type eln, and sign in with the one you have (ChatGPT, Claude or Google)' }
      ko = ConvertFrom-Json '{"unknown": "\ub85c\uadf8\uc778 \uc0c1\ud0dc\ub97c \ud655\uc778\ud560 \uc218 \uc5c6\uc2b5\ub2c8\ub2e4. Ubuntu\uc5d0\uc11c eln\uc744 \uc5c5\ub370\uc774\ud2b8\ud558\uace0 \ub2e4\uc2dc \ud655\uc778\ud558\uc138\uc694.", "out": "\ub85c\uadf8\uc778\ud558\uc9c0 \uc54a\uc558\uc2b5\ub2c8\ub2e4. Ubuntu\uc5d0\uc11c eln\uc744 \uc2e4\ud589\ud558\uace0 \uad6c\ub3c5 \uacc4\uc815\uc73c\ub85c \ub85c\uadf8\uc778\ud558\uc138\uc694."}'
    }
    $lang = if ((Get-UICulture).TwoLetterISOLanguageName -eq 'ko') { 'ko' } else { 'en' }
    $rows.SignIn = if ($signed -and $linux.signinstatus -eq 'OK') { @('OK', "signed in: $signed (one subscription is enough)") }
      elseif ($linux -and $linux.elnstatus -eq 'known') { @('FAIL', $signInText[$lang].out) }
      else { @('FAIL', $signInText[$lang].unknown) }
    $base += ('Codex CLI in Ubuntu: {0} - agy: {1}' -f $(if ($linux -and $linux.codex) { $linux.codex } else { 'MISSING' }), $(if ($agyArm) { 'skipped on ARM' } elseif ($linux -and $linux.agy) { $linux.agy } else { 'MISSING' }))

    if ($script:ElanousKitBlocked) { $itLines += $script:ElanousKitBlocked }

    Write-Host ''
    Write-Host 'Elanous lab check' -ForegroundColor Cyan
    foreach ($name in $rows.Keys) {
      $status = $rows[$name][0]
      $mark = switch ($status) { 'OK' { '[OK]  ' } 'SKIP' { '[SKIP]' } default { '[X]   ' } }
      $color = switch ($status) { 'OK' { 'Green' } 'SKIP' { 'Yellow' } default { 'Red' } }
      Write-Host ('{0} {1,-8} {2}' -f $mark, $name, $rows[$name][1]) -ForegroundColor $color
      Log ('check {0} {1} {2}' -f $name, $status, $rows[$name][1])
    }
    Write-Host 'Base:'
    foreach ($line in $base) { Write-Host ('  ' + $line); Log ('base ' + $line) }
    if ($itLines.Count -gt 0) {
      Write-Host ''
      Write-Host 'Send this line to your IT team:' -ForegroundColor Yellow
      foreach ($line in ($itLines | Select-Object -Unique)) { Write-Host ('  ' + $line) -ForegroundColor Yellow }
    }
    Write-Host ''
    Write-Host "Log: $logPath"
    # Machine codes for the desktop's translated guidance (one per IT line: what, where, how).
    $blocked = @($it.Keys | Where-Object { $itLines -contains $it[$_] } | Sort-Object)
    $summary = [ordered]@{ checkedAt = (Get-Date).ToString('o'); rows = $rows; base = $base; it = @($itLines | Select-Object -Unique); blocked = $blocked; complete = $true }
    # Written whole beside the final name, then moved into place: the desktop never reads half a check.json (complete = the end mark).
    $checkTmp = Join-Path $stateDir 'check.json.tmp'
    $summary | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $checkTmp -Encoding UTF8
    Move-Item -LiteralPath $checkTmp -Destination (Join-Path $stateDir 'check.json') -Force
  }

  function Remove-ResumeTask {
    if (-not (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue)) { return }
    if ($env:ELANOUS_KIT_FROM_TASK -eq '1') {
      # Unregistering the task this window runs in would kill the window (measured 12-02): disable it; the next run removes it.
      Disable-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue | Out-Null
      Log 'resume task disabled'
    } else {
      Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
      Log 'resume task removed'
    }
  }

  function Register-ResumeTask {
    # The resume carries the same choices as the first run (the `apps` argument was lost across the restart - 12-02 run 3).
    $apps = if ($env:ELANOUS_KIT_INSTALL_APPS -eq '1') { "`$env:ELANOUS_KIT_INSTALL_APPS='1'; " } else { '' }
    # The kit the desktop app wrote (a file run, not `irm | iex`) resumes as itself, pinned by its SHA256: the public kit on
    # the main branch is another release (no cli-source.txt step - 12-11 the resume installed the public 0.4.10) and a
    # script fetched from a branch is not what the person approved. A changed local kit stops (its own run header first, so the
    # app following the log after the restart reads this stop, not the restart line before it); the URL only without one.
    $run = "irm '$kitUrl' | iex"
    if ($kitFile -and (Test-Path -LiteralPath $kitFile)) {
      # The logon task runs in a fresh 5.1 process, so carry the same fallback with it.
      $sha256 = {
        param([string] $Path)
        $stream = [IO.File]::OpenRead($Path)
        try {
          $sha = [Security.Cryptography.SHA256]::Create()
          try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
          finally { $sha.Dispose() }
        } finally { $stream.Dispose() }
      }
      if ($PSVersionTable.PSEdition -eq 'Core') {
        $hash = (Get-FileHash -LiteralPath $kitFile -Algorithm SHA256).Hash
      } else { $hash = & $sha256 $kitFile }
      $pathWord = "'" + ($kitFile -replace "['\u2018-\u201b]", '$0$0') + "'"
      $logWord = "'" + ($logPath -replace "['\u2018-\u201b]", '$0$0') + "'"
      $run = "`$k = $pathWord; `$exists = Test-Path -LiteralPath `$k; `$cmdlet = `$PSVersionTable.PSEdition -eq 'Core'; if (`$exists -and !`$cmdlet -and ((& { $sha256 } `$k) -eq '$hash')) { & `$k } elseif (`$exists -and `$cmdlet -and (Get-FileHash -LiteralPath `$k -Algorithm SHA256).Hash -eq '$hash') { & `$k } else { `$t = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'; Add-Content -LiteralPath $logWord -Value @((`$t + ' Elanous lab setup - resume'), (`$t + ' The local setup kit changed after the restart was scheduled - stopping here. Open Elanous to run setup again.')) }"
      Log ('resume runs the local kit ' + $kitFile + ' sha256 ' + $hash)
    }
    $command = "`$env:ELANOUS_KIT_FROM_TASK='1'; $apps`$env:ELANOUS_KIT_URL='$kitUrl'; `$env:ELANOUS_WSL_DISTRO='$distro'; $run"
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -NonInteractive -WindowStyle Hidden -EncodedCommand $encoded"
    if ($isSystem) {
      # Enterprise deployment as SYSTEM: the remaining steps belong to whoever signs in next (no admin needed after WSL).
      $trigger = New-ScheduledTaskTrigger -AtLogOn
      $principal = New-ScheduledTaskPrincipal -GroupId 'S-1-5-32-545' -RunLevel Limited
    } else {
      $user = '{0}\{1}' -f $env:USERDOMAIN, $env:USERNAME
      $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
      $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
    }
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 8)
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force -ErrorAction Stop | Out-Null
    Log 'resume task registered'
  }

  # DESKTOP-WIN-RESUME-OPEN-APP (12-14 Korean rehearsal: after the restart the kit resumed in the background but no Elanous window
  # opened - a 4th input). The desktop app registers itself in the signed-in person's HKCU RunOnce before it runs this kit (as that
  # person, not elevated - an elevated kit may run as another administrator account) and leaves the restart question in its own
  # language beside this script: restart-prompt.txt (one UTF-8 line; it says whether Elanous reopens by itself). This kit stays ASCII.
  function Read-StateLine([string] $Name) {
    $dirs = @()
    if ($kitFile) { $dirs += (Split-Path -Parent $kitFile) }
    $dirs += $stateDir
    foreach ($dir in $dirs) {
      $path = Join-Path $dir $Name
      if (-not (Test-Path -LiteralPath $path)) { continue }
      $line = ([string](Get-Content -LiteralPath $path -Encoding UTF8 -TotalCount 1 -ErrorAction SilentlyContinue)).Trim()
      if ($line) { return $line }
    }
    return $null
  }

  function Confirm-Restart {
    try {
      Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
      $question = Read-StateLine 'restart-prompt.txt'
      if (-not $question) { $question = 'Windows needs to restart to finish installing WSL. Save your work first. Setup continues after you sign in. Restart in 60 seconds?' }
      $answer = [System.Windows.Forms.MessageBox]::Show(
        $question,
        'Elanous Setup', 'YesNo', 'Question', 'Button2', 'DefaultDesktopOnly')
      return ($answer -eq 'Yes')
    } catch {
      Log "Could not show restart confirmation: $($_.Exception.Message)"
      return $false
    }
  }

  function Request-Restart {
    $countPath = Join-Path $stateDir 'restarts.txt'
    $count = 0
    try { $count = [int](Get-Content -LiteralPath $countPath -Raw -ErrorAction Stop) } catch { }
    if ($count -ge 2) {
      # Two restarts did not finish WSL: stop instead of restarting forever, and say where it stopped.
      Say 'WSL is still not ready after two restarts - stopping here instead of restarting again.'
      $script:ElanousKitBlocked += $it.restarts
      Remove-ResumeTask
      Remove-Item -LiteralPath $countPath -Force -ErrorAction SilentlyContinue
      Invoke-Check
      return
    }
    Set-Content -LiteralPath $countPath -Value ($count + 1)
    try { Register-ResumeTask } catch {
      Say "Could not register the automatic resume ($($_.Exception.Message)). After the restart, paste the same line again."
    }
    if ($env:ELANOUS_KIT_NO_RESTART -eq '1' -or $isSystem -or -not (Confirm-Restart)) {
      Say 'Restart Windows; setup continues after you sign in.'
      return
    }
    $restart = Run 'shutdown.exe' @('/r', '/t', '60', '/c', 'Elanous setup: restarting to finish WSL. Setup continues after you sign in.') 30
    if ($restart.Code -eq 0) {
      # The desktop watches this log and registers its sign-in launch before the countdown ends.
      Say 'WSL is installed. Windows restarts in 60 seconds; setup continues by itself after you sign in.'
    } else {
      Log "Windows rejected the restart request: $(Short $restart)"
      Say 'Restart Windows; setup continues after you sign in.'
    }
  }

  # ---- setup ----------------------------------------------------------------------------------------------------
  $script:ElanousKitBlocked = @()
  $script:ElanousKitProgress = $false
  if ($mode -eq 'check') { Invoke-Check; return }
  $script:ElanousKitProgress = $true

  # Microsoft's WindowsDeveloperConfig uses this per-user marker to suppress the WSL welcome app.
  if (-not $isSystem) {
    $wslSettings = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss'
    try {
      if (-not (Test-Path $wslSettings)) { New-Item -Path $wslSettings -ErrorAction Stop | Out-Null }
      New-ItemProperty -Path $wslSettings -Name 'OOBEComplete' -Value 1 -PropertyType DWord -Force -ErrorAction Stop | Out-Null
    } catch {
      Log "Could not suppress WSL Welcome: $($_.Exception.Message)"
    }
  }

  Say "Elanous lab setup - log: $logPath"
  Step '1/7 Windows and WSL'
  # PowerShell 7 first: it needs no restart and no WSL, so a PC whose WSL is blocked (BIOS, policy) still gets it.
  if (-not $isSystem) { Install-PowerShell7 }
  $freeGb = Get-FreeGb
  $wslReady = Get-WslReady
  if (-not $wslReady) {
    if ($freeGb -ge 0 -and $freeGb -lt $minFreeGb) { $script:ElanousKitBlocked += $it.disk; Say "Not enough free disk space for WSL ($freeGb GB free, $minFreeGb GB needed) - stopping here."; Invoke-Check; return }
    $build = [Environment]::OSVersion.Version.Build
    if ($build -lt 19041) { $script:ElanousKitBlocked += $it.build; Say "Windows build $build is too old for WSL 2."; Invoke-Check; return }
    $policy = (Get-ItemProperty 'HKLM:\SOFTWARE\Policies\WSL' -Name AllowWSL -ErrorAction SilentlyContinue).AllowWSL
    if ($policy -eq 0) { $script:ElanousKitBlocked += $it.policy; Say 'WSL is turned off by a company policy.'; Invoke-Check; return }
    $cs = Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue
    $cpu = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not ($cs.HypervisorPresent -or $cpu.VirtualizationFirmwareEnabled)) {
      $script:ElanousKitBlocked += $it.virtualization; Say 'CPU virtualization is off in the BIOS/UEFI.'; Invoke-Check; return
    }
    if (-not ($isAdmin -or $isSystem)) {
      $script:ElanousKitBlocked += $it.admin
      Say 'WSL is not installed yet, and installing it needs an administrator PowerShell (right-click Start > Terminal (Admin)).'
      Invoke-Check; return
    }
    Say 'Installing WSL (Windows Subsystem for Linux)... this can take a few minutes.'
    $install = Run 'wsl.exe' @('--install', '--no-distribution') 1800 -Console
    # 3010 = installed, restart required (measured 12-02 once the exit code was read correctly).
    if ($install.Code -ne 0 -and $install.Code -ne 3010) {
      # Older inbox wsl.exe without --no-distribution: turn the two Windows features on directly.
      Say 'Turning on the WSL Windows features...'
      Run 'dism.exe' @('/online', '/enable-feature', '/featurename:Microsoft-Windows-Subsystem-Linux', '/all', '/norestart') 1800 | Out-Null
      Run 'dism.exe' @('/online', '/enable-feature', '/featurename:VirtualMachinePlatform', '/all', '/norestart') 1800 | Out-Null
    }
    if ($install.Code -ne 3010 -and -not (Get-RebootPending) -and -not (Get-WslReady)) {
      # Features are on but the WSL package itself is missing: install it from Microsoft directly.
      Say 'Installing the WSL package...'
      Run 'wsl.exe' @('--update') 1800 -Console | Out-Null
    }
    if ($install.Code -eq 3010 -or -not (Get-WslReady) -or (Get-RebootPending)) {
      if (-not $isSystem -and -not (Find-GitForWindows) -and $env:ELANOUS_KIT_INSTALL_APPS -eq '1') {
        $gitProblem = Install-WithWinget 'Git.Git' @('-s', 'winget', '--scope', 'machine')
        if ($gitProblem) { Log "git for windows: $gitProblem" }
      }
      Request-Restart
      return
    }
  }
  Say 'WSL is ready.'
  Remove-Item -LiteralPath (Join-Path $stateDir 'restarts.txt') -Force -ErrorAction SilentlyContinue
  if ($isSystem) { Say 'Running as SYSTEM: the Ubuntu and Elanous steps run at the next user sign-in.'; try { Register-ResumeTask } catch { }; return }

  Step "2/7 $distro"
  # Ubuntu 26.04 asks a metrics opt-in question (Y/n/e) at its first interactive start; its ubuntu-insights.sh reads
  # this per-user Windows value first and then asks nothing (12-03 clean VM). Preset "no" unless the person chose already.
  $consentKey = 'HKCU:\Software\Canonical\Ubuntu'
  if ($null -eq (Get-ItemProperty -Path $consentKey -Name 'UbuntuInsightsConsent' -ErrorAction SilentlyContinue)) {
    New-Item -Path $consentKey -Force -ErrorAction SilentlyContinue | Out-Null
    New-ItemProperty -Path $consentKey -Name 'UbuntuInsightsConsent' -Value 0 -PropertyType DWord -Force -ErrorAction SilentlyContinue | Out-Null
    Log 'ubuntu insights consent preset to 0'
  }
  $distroId = Get-DistroId
  $found = Find-Distro
  if (-not $found -and $distroId -ne '') {
    # The two lists do not say the same: one more try, then stop. Installing here could meet the person's own Ubuntu.
    Start-Sleep -Seconds 3
    $distroId = Get-DistroId
    $found = Find-Distro
    if (-not $found -and $distroId -ne '') { Stop-OnUbuntu "Windows did not give the list of its Linux systems, so it is not known whether $distro is there. Nothing was installed"; return }
  }
  if (-not $found) {
    if ($freeGb -ge 0 -and $freeGb -lt $minFreeGb) { $script:ElanousKitBlocked += $it.disk; Say "Not enough free disk space for $distro ($freeGb GB free, $minFreeGb GB needed) - stopping here."; Invoke-Check; return }
    Say "Installing $distro... this downloads about 1 GB."
    $install = Run 'wsl.exe' @('--install', '-d', $distro, '--no-launch') 3600
    $added = $install.Code -eq 0
    $found = Find-Distro
    if (-not $found) {
      # Retry without the Store instead of invoking the distribution's interactive launcher.
      $install = Run 'wsl.exe' @('--install', '-d', $distro, '--no-launch', '--web-download') 3600
      $added = $added -or $install.Code -eq 0
      $found = Find-Distro
    }
    if (-not $found -and (Get-RebootPending) -and ($isAdmin -or $isSystem)) { Say 'Windows still has to restart to finish WSL.'; Request-Restart; return }
    if (-not $found) {
      $why = Short $install
      if (VirtualizationBlocked $why) { $script:ElanousKitBlocked += $it.virtualization }
      elseif ($why -match 'network|0x80072ee|download|resolve') { $script:ElanousKitBlocked += $it.network }
      Say "$distro could not be installed: $why"
      Invoke-Check; return
    }
    $distroId = Get-DistroId
    # Ours = it was not there before, and wsl.exe itself said that it installed it (it says ERROR_ALREADY_EXISTS otherwise).
    if ($added -and $distroId) { Set-Content -LiteralPath (Join-Path $stateDir 'own-distro.txt') -Value $distroId -Encoding ASCII; Log "installed by this kit: $distro $distroId" }
  }
  $own = Test-OwnDistro $distroId
  $boot = Run 'wsl.exe' @('-d', $distro, '-u', 'root', '--exec', '/bin/true') 600
  if ($boot.Code -ne 0 -and (Get-RebootPending) -and ($isAdmin -or $isSystem)) { Say 'Windows still has to restart to finish WSL.'; Request-Restart; return }
  if ($boot.Code -ne 0) {
    $why = Short $boot
    if (VirtualizationBlocked $why) { $script:ElanousKitBlocked += $it.virtualization }
    Say "$distro does not start: $why"
    Invoke-Check; return
  }
  # Who opens it, before anything in it changes. The distribution's own default user wins (Ubuntu's first-run user is kept in
  # the registry, not in wsl.conf). A user is made only in an Ubuntu this kit installed itself.
  $existing = ''
  foreach ($try in 1..2) {
    $ask = Run 'wsl.exe' @('-d', $distro, '--exec', 'id', '-un') 120
    if ($ask.Code -eq 0) { $existing = "$($ask.Out -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -First 1)".Trim() }
    if ($existing) { break }
    if ($try -eq 1) { Start-Sleep -Seconds 3 }
  }
  if (-not $existing) { Stop-OnUbuntu "$distro did not say which user it opens with. Nothing in it was changed"; return }
  if ($existing -cne 'root' -and $existing -cmatch '^[a-z_][a-z0-9_-]{0,31}$') { $linuxUser = $existing }
  elseif ($existing -ceq 'root' -and $own) { $linuxUser = Get-LinuxUserName }
  elseif ($existing -ceq 'root') { Stop-OnUbuntu "The $distro that was already on this PC opens as root, without an ordinary Linux user. Nothing in it was changed"; return }
  else { Stop-OnUbuntu "The $distro that was already on this PC opens as '$existing'. Setup can only use a name in small letters, digits, _ and -. Nothing in it was changed"; return }
  # The app hands its own package over as /mnt/c/... An Ubuntu with the drives elsewhere got the public release instead, and the
  # settings could not be copied (12-30, a wsl.conf with another automount root).
  $drives = '/mnt/' + $env:SystemRoot.Substring(0, 1).ToLowerInvariant() + $env:SystemRoot.Substring(2).Replace('\', '/')
  if ((Run 'wsl.exe' @('-d', $distro, '-u', 'root', '--exec', 'test', '-d', $drives) 120).Code -ne 0) {
    Stop-OnUbuntu "$distro does not show the Windows drives under /mnt. Nothing in it was changed" $it.drives; return
  }
  if ($found.Version -ne 2) {
    Say "Converting $distro to WSL 2..."
    Run 'wsl.exe' @('--set-version', $distro, '2') 1800 | Out-Null
  }
  Run 'wsl.exe' @('--set-default', $distro) 60 | Out-Null
  Say "$distro is ready."

  Step '3/7 Linux user'
  $userScript = @'
set -e
u=__USER__
if ! id -u "$u" >/dev/null 2>&1; then
  # A user this kit creates has no password and passwordless sudo; an existing user keeps its own password.
  useradd --create-home --shell /bin/bash "$u"
  passwd -d "$u" >/dev/null 2>&1 || true
  printf '%s ALL=(ALL) NOPASSWD:ALL\n' "$u" > "/etc/sudoers.d/90-elanous-$u"
  chmod 0440 "/etc/sudoers.d/90-elanous-$u"
fi
usermod -aG sudo "$u" 2>/dev/null || true
# The file as it was before Elanous, once: a later run never replaces that copy.
if [ -e /etc/wsl.conf ] && [ ! -e /etc/wsl.conf.before-elanous ]; then cp -p /etc/wsl.conf /etc/wsl.conf.before-elanous; fi
touch /etc/wsl.conf
awk -v u="$u" '
  function flush() { if (sec == "boot" && !b) { print "systemd=true"; b = 1 } if (sec == "user" && !d) { print "default=" u; d = 1 } }
  /^[[:space:]]*\[/ { flush(); sec = tolower($0); gsub(/[][[:space:]]/, "", sec); print; next }
  sec == "boot" && /^[[:space:]]*systemd[[:space:]]*=/ { next }
  sec == "user" && /^[[:space:]]*default[[:space:]]*=/ { next }
  { print }
  END { flush(); if (!b) { print "[boot]"; print "systemd=true" } if (!d) { print "[user]"; print "default=" u } }
' /etc/wsl.conf > /etc/wsl.conf.elanous && mv /etc/wsl.conf.elanous /etc/wsl.conf
loginctl enable-linger "$u" 2>/dev/null || mkdir -p /var/lib/systemd/linger && touch "/var/lib/systemd/linger/$u"
# Sign-in links opened inside Ubuntu (codex, eln, agy) go to the Windows default browser.
cat > /usr/local/bin/elanous-open-url <<'EOS'
#!/bin/sh
# Open a URL in the Windows default browser from WSL (Elanous lab kit).
[ -n "$1" ] || exit 1
q=$(printf '%s' "$1" | sed "s/'/''/g")
exec powershell.exe -NoProfile -NonInteractive -Command "Start-Process '$q'" >/dev/null 2>&1
EOS
chmod 0755 /usr/local/bin/elanous-open-url
cat > /etc/profile.d/elanous-lab.sh <<'EOS'
# Elanous lab kit: Windows browser for sign-in links, and one hint line when the Ubuntu window opens.
[ -n "$BROWSER" ] || export BROWSER=/usr/local/bin/elanous-open-url
case "$-" in *i*) [ -n "$ELANOUS_LAB_HINT" ] || { export ELANOUS_LAB_HINT=1; echo "Elanous lab ready - type: eln    (codex and agy work here too)"; } ;; esac
EOS
grep -q elanous-lab.sh /etc/bash.bashrc 2>/dev/null || printf '[ -r /etc/profile.d/elanous-lab.sh ] && . /etc/profile.d/elanous-lab.sh\n' >> /etc/bash.bashrc
echo "user-ready $u"
'@
  $made = Bash 'root' ($userScript -replace '__USER__', $linuxUser) 300
  if ($made.Code -ne 0) { Say "The Linux user could not be created: $(Short $made)"; Invoke-Check; return }
  Run 'wsl.exe' @('--terminate', $distro) 120 | Out-Null
  $who = (Run 'wsl.exe' @('-d', $distro, '--exec', 'id', '-un') 300).Out.Trim()
  if ($who -ne $linuxUser) { Say "Default Linux user is '$who', expected '$linuxUser'." } else { Say "Linux user '$linuxUser' is ready." }

  function Invoke-WslBaseTools {
  Step '4/7 Base tools in Ubuntu (Python, Node.js, Rust)'
  # Also works for irm | iex (no checkout). Pass data, never shell source, from the kit's release.
  $repo = $kitUrl -replace '/scripts/windows-setup\.ps1$', ''
  $source = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($repo))
  $common = @'
set -o pipefail
repo=$(echo __SOURCE__ | base64 -d)
policy() { curl -fsSL "$repo/$1" | tr -d '\r'; }
node_policy() {
  node_major=$(policy graphs/policies/subscription-sign-in.yaml | awk '
    /^[^ ]/ { node=($1=="node:"); native=0 }
    /^  [^ ]/ { native=node && $1=="win_native:" }
    native && $1=="min_major:" { print $2 }')
  [[ $node_major =~ ^[1-9][0-9]*$ ]]
}
node_ready() {
  node_version=$(node --version 2>/dev/null)
  [[ $node_version =~ ^v([0-9]+)\. ]] && [ "${BASH_REMATCH[1]}" -ge "$node_major" ]
}
'@
  $common = $common.Replace('__SOURCE__', $source) + "`n"
  $baseScript = @'
export DEBIAN_FRONTEND=noninteractive
apt-get -o DPkg::Lock::Timeout=600 update -q &&
  apt-get -o DPkg::Lock::Timeout=600 install -y -q git curl ca-certificates build-essential python3 python3-venv unzip xz-utils ripgrep pkg-config ||
  echo 'apt: update/install failed'
if node_policy && ! node_ready && ! apt-cache madison nodejs | awk '{print $3}' | grep -q "^$node_major\."; then
  if curl -fsSL https://deb.nodesource.com/setup_${node_major}.x | bash -; then
    # Leave an older distro package intact. The user can unpack the new one privately.
    command -v node >/dev/null || apt-get -o DPkg::Lock::Timeout=600 install -y -q nodejs
  else
    echo 'NodeSource setup failed'
  fi
fi
'@
  $devScript = @'
data="${XDG_DATA_HOME:-$HOME/.local/share}/elanous"
venv="$data/python/venv"
cd "$HOME" || exit 1
line='export PATH="${XDG_DATA_HOME:-$HOME/.local/share}/elanous/python/venv/bin:${XDG_DATA_HOME:-$HOME/.local/share}/elanous/node/usr/bin:$HOME/.cargo/bin:$HOME/.local/bin:$PATH"'
for rc in .profile .bashrc; do
  grep -Fqx "$line" "$rc" 2>/dev/null || printf '\n%s\n' "$line" >> "$rc"
done
export PATH="$venv/bin:$data/node/usr/bin:$HOME/.cargo/bin:$HOME/.local/bin:$PATH"

prepare_python() {
  local backup=
  pin=$(policy .python-version) && [[ $pin =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 1
  if [ "$("$venv/bin/python" -V 2>/dev/null)" != "Python $pin" ]; then
    command -v uv >/dev/null || curl -fsSL https://astral.sh/uv/install.sh | UV_NO_MODIFY_PATH=1 sh || return 1
    uv python install "$pin" || return 1
    # Preserve packages in an older venv and restore it if seeding fails.
    if [ -e "$venv" ]; then
      backup=$(mktemp -d "$data/python/previous.XXXXXXXX") && mv "$venv" "$backup/venv" || return 1
    fi
    if ! uv venv --managed-python --python "$pin" --seed "$venv"; then
      if [ -n "$backup" ]; then
        [ ! -e "$venv" ] || mv "$venv" "$backup/incomplete"
        mv "$backup/venv" "$venv"
      fi
      return 1
    fi
  fi
  [ "$(python -V)" = "Python $pin" ]
}
prepare_node() {
  node_policy || return 1
  node_ready && return 0
  (dir=$(mktemp -d) && cd "$dir" || exit 1
   trap 'rm -rf "$dir"' EXIT
   apt-get download "nodejs=${node_major}.*" && dpkg-deb -x nodejs_*.deb "$data/node") && node_ready
}
rust_ready() {
  rust_version=$(rustc --version | awk '{print $2}')
  [[ $rust_version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] &&
    [ "$(printf '%s\n' "$floor" "$rust_version" | sort -V | head -1)" = "$floor" ] &&
    cargo --version >/dev/null || return 1
  rust_reason=cc; cc --version >/dev/null || return 1
  rust_reason=pkg-config; pkg-config --version >/dev/null || return 1
  rust_reason=rustup
}
prepare_rust() {
  rust_reason=policy
  manifest=$(policy graphs/policies/dev-toolchains.yaml) || return 1
  rust_policy=$(echo "$manifest" | awk '
    /^[^ ]/ { tools=($1=="dev_toolchains:"); rust=0 }
    /^  [^ ]/ { rust=tools && $1=="rust:" }
    rust && /^    [^ ]/ { print $1, $2 }')
  channel=$(echo "$rust_policy" | awk '$1=="channel:" {print $2}')
  floor=$(echo "$rust_policy" | awk '$1=="min_version:" {print $2}' | tr -d '"')
  [[ $channel =~ ^[a-z]+$ && $floor =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 1
  rust_reason=rustup
  if ! command -v rustup >/dev/null; then
    curl -fsSL https://sh.rustup.rs | sh -s -- -y --default-toolchain "$channel" --profile minimal --no-modify-path || return 1
  elif ! rust_ready || ! rustup show active-toolchain | grep -q "^$channel-"; then
    rustup toolchain install "$channel" --profile minimal && rustup default "$channel" || return 1
  fi
  rust_ready && rustup show active-toolchain | grep -q "^$channel-"
}
prepare_python && py="$pin ok" || py="${pin:-policy} uv/venv failed"
prepare_node && js="$node_version ok" || js="${node_version:-missing} policy/NodeSource failed"
prepare_rust && rs="$rust_version ok" || rs="${rust_version:-missing} $rust_reason failed"
printf 'python %s - node %s - rust %s\n' "$py" "$js" "$rs"
[[ $py == *' ok' && $js == *' ok' && $rs == *' ok' ]]
'@
  # Cache the same two phases in a root-owned executable for doctor repairs.
  # A repair targets this distribution only, without re-running user setup or terminating WSL.
  $repair = @'
#!/bin/bash
__COMMON__
if [ "$(id -u)" = 0 ]; then
__BASE__
else
wsl.exe -d "${WSL_DISTRO_NAME:?}" -u root --exec /usr/local/bin/elanous-wsl-base-tools
__DEV__
fi
'@
  $repair = $repair.Replace('__COMMON__', $common).Replace('__BASE__', $baseScript).Replace('__DEV__', $devScript)
  $cache = @'
install -m 755 /dev/stdin /usr/local/bin/elanous-wsl-base-tools <<'ELANOUS_REPAIR' || echo 'repair command unavailable'
__REPAIR__
ELANOUS_REPAIR
'@
  $cache = $cache.Replace('__REPAIR__', $repair) + "`n"
  $baseResult = Bash 'root' ($cache + $common + $baseScript) 3600
  if ($baseResult.Code -ne 0 -or $baseResult.Out -match 'apt:|NodeSource setup failed|repair command unavailable') {
    $why = Short $baseResult
    if ($why -match 'Could not resolve|Temporary failure|Failed to fetch|curl: \(6\)|curl: \(7\)') { $script:ElanousKitBlocked += $it.network }
    Say "Base tools: $why"
  }

  $devResult = Bash $linuxUser ($common + $devScript) 3600
  if (-not $devResult.Out -or -not $devResult.Out.Trim()) { Say "Ubuntu developer tools: $(Short $devResult)" }
  else { Say ($devResult.Out.Trim() -split "`r?`n" | Select-Object -Last 1) }

  }
  Invoke-WslBaseTools

  Step '5/7 Codex CLI and Antigravity CLI (agy) in Ubuntu'
  # Official installers only: npm @openai/codex (developers.openai.com/codex/cli) and antigravity.google/cli/install.sh (~/.local/bin/agy).
  $codexResult = Bash 'root' 'command -v codex >/dev/null 2>&1 || npm install -g @openai/codex; codex --version' 1800
  if ($codexResult.Code -eq 0) { Say ('Codex CLI ' + ($codexResult.Out.Trim() -split "`r?`n" | Select-Object -Last 1)) } else { Say "Codex CLI install failed: $(Short $codexResult)" }
  $agyScript = @'
set -e
cd ~
# The installer is saved first and run from the file: `curl ... | bash </dev/null` gave bash an empty script (12-03 VM).
if [ ! -x "$HOME/.local/bin/agy" ]; then
  t=$(mktemp)
  curl -fsSL https://antigravity.google/cli/install.sh -o "$t"
  if ! bash "$t" </dev/null; then
    # Windows on ARM (Snapdragon): a failed agy install is one line, never a stop.
    if [ "$(uname -m)" != "x86_64" ]; then rm -f "$t"; echo "agy skipped on $(uname -m) (Windows on ARM)"; exit 0; fi
    rm -f "$t"; exit 1
  fi
  rm -f "$t"
fi
if [ -x "$HOME/.local/bin/agy" ]; then sudo -n ln -sf "$HOME/.local/bin/agy" /usr/local/bin/agy || true; fi
echo "agy $("$HOME/.local/bin/agy" --version </dev/null 2>/dev/null | head -n 1)"
'@
  $agyResult = Bash $linuxUser $agyScript 1800
  if ($agyResult.Code -eq 0) { Say ($agyResult.Out.Trim() -split "`r?`n" | Select-Object -Last 1) } else { Say "Antigravity CLI (agy) install failed: $(Short $agyResult)" }

  Step '6/7 Elanous in Ubuntu'
  if ($env:ELANOUS_KIT_SKIP_ELANOUS -eq '1') {
    Say 'Skipped (ELANOUS_KIT_SKIP_ELANOUS=1).'
  } else {
    $elanousScript = @'
set -e
cd ~
export PATH="$HOME/.local/share/elanous/bin:$PATH"
app_version=__CLI_VERSION__
cli_installer=__CLI_INSTALLER__
cli_tarball=__CLI_TARBALL__
raised=0
export ELANOUS_INSTALL_OWNER=desktop-app
if [ -n "$app_version" ] && [ -f "$cli_installer" ] && [ -f "$cli_tarball" ]; then
  # The desktop app's own release: install it, raise an older CLI to it, never lower a newer one.
  installed=$(python3 -c 'import json,os; p=os.path.join(os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share"),"elanous","install.json"); print(json.load(open(p)).get("version") or "")' 2>/dev/null || true)
  order=$(python3 - "$installed" "$app_version" <<'PY'
import re, sys
def key(v):
    m = re.match(r'^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$', v.strip())
    if not m: return None
    core = tuple(int(m.group(i)) for i in (1, 2, 3))
    if m.group(4) is None: return (core, 1, ())
    return (core, 0, tuple((0, int(x), '') if x.isdigit() else (1, 0, x) for x in m.group(4).split('.')))
a, b = key(sys.argv[1]), key(sys.argv[2])
print('' if a is None or b is None else (-1 if a < b else (1 if a > b else 0)))
PY
)
  if [ -z "$installed" ] || [ "$order" = "-1" ]; then
    echo "elanous-cli-source $app_version (this app's release; installed ${installed:-none})"
    bash "$cli_installer" --source "$cli_tarball" --yes --no-setup </dev/null
    [ -z "$installed" ] || raised=1
  elif [ "$order" = "0" ]; then
    echo "elanous-cli-same $installed (this app's release)"
  else
    echo "elanous-cli-kept $installed (this app's release is $app_version)"
  fi
elif ! command -v elanous >/dev/null 2>&1; then
  curl -fsSL __INSTALL_SH__ | bash -s -- --yes --no-setup
fi
elanous setup --yes </dev/null || echo "setup-incomplete"
# This user has passwordless sudo (step 3), so doctor may run its own sudo install lines too.
elanous doctor --fix --yes --sudo </dev/null >/dev/null 2>&1 || echo "doctor-left-items"
eln nexus install --systemd-user </dev/null
# A raised CLI: the running daemon is still the old release until it restarts.
if [ "$raised" = 1 ]; then systemctl --user restart elanous-nexus.service 2>/dev/null || true; fi
# `wsl -d Ubuntu -- eln ...` runs a non-login shell that never reads ~/.profile: put the two commands on the system PATH.
for b in eln elanous; do
  if [ -x "$HOME/.local/share/elanous/bin/$b" ]; then sudo -n ln -sf "$HOME/.local/share/elanous/bin/$b" "/usr/local/bin/$b" || true; fi
done
echo "elanous-ready $(elanous --version 2>/dev/null | head -n 1)"
'@
    $cliSource = Read-CliSource
    if ($cliSource) { Say ('This app''s release: Elanous {0} (the package from the app)' -f $cliSource['version']) }
    $elanousScript = $elanousScript.Replace('__INSTALL_SH__', $installShUrl)
    $elanousScript = $elanousScript.Replace('__CLI_VERSION__', $(if ($cliSource) { ShWord $cliSource['version'] } else { "''" }))
    $elanousScript = $elanousScript.Replace('__CLI_INSTALLER__', $(if ($cliSource) { ShWord $cliSource['installer'] } else { "''" }))
    $elanousScript = $elanousScript.Replace('__CLI_TARBALL__', $(if ($cliSource) { ShWord $cliSource['tarball'] } else { "''" }))
    $elanousResult = Bash $linuxUser $elanousScript 3600
    foreach ($l in ($elanousResult.Out -split "`r?`n")) { if ($l -match '^elanous-cli-(source|same|kept) ') { Say $l.Trim() } }
    if ($elanousResult.Code -eq 0) { Say ($elanousResult.Out.Trim() -split "`r?`n" | Select-Object -Last 1) } else { Say "Elanous step failed (the common base above is still complete): $(Short $elanousResult)" }
  }

  Step '7/7 Desktop apps'
  if ($env:ELANOUS_KIT_INSTALL_APPS -eq '1') {
    if (-not (Find-GitForWindows)) { $p = Install-WithWinget 'Git.Git' @('-s', 'winget'); if ($p) { Say "Git for Windows: $p" } }
    if (-not (Find-CodexApp)) { $p = Install-WithWinget '9PLM9XGG6VKS' @('-s', 'msstore'); if ($p) { Say "Codex app: $p - install it from https://developers.openai.com/codex/app/windows" } }
    if (-not (Find-ClaudeApp)) {
      $p = Install-WithWinget 'Anthropic.Claude' @('-s', 'winget')
      if ($p) { Say "Claude app: $p - install it from https://claude.ai/download" }
      else { for ($i = 0; $i -lt 30 -and -not (Find-ClaudeApp); $i++) { Start-Sleep -Seconds 2 } }
    }
  } else {
    Say 'Next: install the Codex (ChatGPT) and Claude desktop apps from the official pages in your class guide (checked below).'
    Say 'In the Ubuntu window: eln, codex and agy are ready.'
  }

  Remove-ResumeTask
  Invoke-Check
}

# `& ([scriptblock]::Create((irm <url>))) check` passes 'check' here; a plain `irm <url> | iex` passes nothing.
Invoke-ElanousWindowsSetup $(if ($args -contains 'check') { 'check' } elseif ($args -contains 'apps') { 'apps' } else { '' })
