# WIN-LEASE-RUNNER-BOOTSTRAP (RTCU 12-17) — turn a fresh leased Windows VM (Azure run-command · SYSTEM) into a Skydive runner host:
# OpenSSH server (key only · the runner's own public key) · a dedicated auto-logon test account (its password is made here, in the VM,
# and never leaves it) · CPython 3.12 x64 venv with the hashed runner requirements at the policy path · Windows Update paused.
# Throwaway VM only: the lease stop deletes the whole resource group (잔재 0). Windows PowerShell 5.1 — no pwsh 7 assumed.
param(
  [Parameter(Mandatory = $true)][string]$PubKey,         # ssh public key of the runner host (one line · public)
  [Parameter(Mandatory = $true)][string]$ReqB64,         # scripts/win-scenario/requirements.txt, base64 (hashes pinned)
  [string]$User = 'elanrun',
  [string]$Root = 'C:\land-shared'
)
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$log = New-Object System.Collections.Generic.List[string]
function step($name, [scriptblock]$b) { try { & $b; $log.Add("ok   $name") } catch { $log.Add("FAIL $name :: $($_.Exception.Message)") } }

step 'openssh' {
  if (-not (Get-Service sshd -ErrorAction SilentlyContinue)) { Add-WindowsCapability -Online -Name 'OpenSSH.Server~~~~0.0.1.0' | Out-Null }
  Set-Service sshd -StartupType Automatic; Start-Service sshd
  # Key only: the first start writes the default sshd_config (password auth on). Global keys go before any Match block, so
  # drop our keys wherever they are and put them first · restart · then read the effective config back (sshd -T) or fail the step.
  $cfg = Join-Path $env:ProgramData 'ssh\sshd_config'
  # Every cmdlet here stops on error (the global preference is Continue): a failed read must not write an empty config
  # (that would drop the Match Group administrators key path) and a failed restart must not pass on the on-disk sshd -T alone.
  $raw = Get-Content -LiteralPath $cfg -ErrorAction Stop
  if (-not $raw) { throw "sshd_config empty or unreadable: $cfg" }
  $keep = @($raw | Where-Object { $_ -notmatch '^\s*#?\s*(PasswordAuthentication|KbdInteractiveAuthentication)\b' })
  Set-Content -LiteralPath $cfg -Encoding ascii -Value (@('PasswordAuthentication no', 'KbdInteractiveAuthentication no') + $keep) -ErrorAction Stop
  Restart-Service sshd -ErrorAction Stop
  if ((Get-Service sshd -ErrorAction Stop).Status -ne 'Running') { throw 'sshd not Running after restart' }
  $eff = & (Join-Path $env:WINDIR 'System32\OpenSSH\sshd.exe') -T
  if (-not ($eff -match '^passwordauthentication no$') -or -not ($eff -match '^kbdinteractiveauthentication no$')) { throw 'sshd still accepts passwords' }
  if (-not (Get-NetFirewallRule -Name 'eln-sshd' -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -Name 'eln-sshd' -DisplayName 'eln sshd' -Direction Inbound -Protocol TCP -LocalPort 22 -Action Allow | Out-Null }
}
step 'account' {
  Add-Type -AssemblyName System.Web
  $pw = [System.Web.Security.Membership]::GeneratePassword(32, 6)
  $sec = ConvertTo-SecureString $pw -AsPlainText -Force
  if (Get-LocalUser -Name $User -ErrorAction SilentlyContinue) { Set-LocalUser -Name $User -Password $sec } else { New-LocalUser -Name $User -Password $sec -PasswordNeverExpires | Out-Null }
  Add-LocalGroupMember -Group 'Administrators' -Member $User -ErrorAction SilentlyContinue
  $w = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
  Set-ItemProperty $w AutoAdminLogon '1'; Set-ItemProperty $w DefaultUserName $User; Set-ItemProperty $w DefaultDomainName $env:COMPUTERNAME
  Set-ItemProperty $w DefaultPassword $pw
  Remove-Variable pw
}
step 'ssh-key' {
  $f = 'C:\ProgramData\ssh\administrators_authorized_keys'
  New-Item -ItemType Directory -Force (Split-Path $f) | Out-Null
  [IO.File]::WriteAllText($f, $PubKey.Trim() + "`r`n", (New-Object Text.UTF8Encoding $false))
  icacls.exe $f /inheritance:r /grant 'Administrators:F' /grant 'SYSTEM:F' | Out-Null
}
step 'python' {
  if (-not (Test-Path 'C:\Python312\python.exe')) {
    $exe = Join-Path $env:TEMP 'py312.exe'
    Invoke-WebRequest -UseBasicParsing 'https://www.python.org/ftp/python/3.12.10/python-3.12.10-amd64.exe' -OutFile $exe
    Start-Process $exe -ArgumentList '/quiet', 'InstallAllUsers=1', 'TargetDir=C:\Python312', 'Include_launcher=0', 'Include_test=0' -Wait
  }
  New-Item -ItemType Directory -Force $Root | Out-Null
  & 'C:\Python312\python.exe' -m venv "$Root\uia-venv"
  $req = Join-Path $Root 'requirements.txt'
  [IO.File]::WriteAllBytes($req, [Convert]::FromBase64String($ReqB64))
  & "$Root\uia-venv\Scripts\python.exe" -m pip install --disable-pip-version-check -q --require-hashes -r $req
  if ($LASTEXITCODE -ne 0) { throw "pip rc $LASTEXITCODE" }
  icacls.exe $Root /grant "${User}:(OI)(CI)M" | Out-Null
}
step 'pause-updates' {
  $u = 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'
  New-Item -Force $u | Out-Null
  $until = (Get-Date).AddDays(7).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  Set-ItemProperty $u PauseUpdatesExpiryTime $until; Set-ItemProperty $u PauseFeatureUpdatesEndTime $until; Set-ItemProperty $u PauseQualityUpdatesEndTime $until
}
$log | ForEach-Object { Write-Output $_ }
# The auto-logon takes effect on the next boot; the caller restarts the VM (az vm restart) and checks `query user` over ssh.
