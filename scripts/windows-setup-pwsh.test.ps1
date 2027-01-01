param([Parameter(Mandatory)][string] $KitPath)
# DESKTOP-WIN-ENV-AUTOSETUP: runs the real kit (its normal entry point) with only the outside world mocked - winget, wsl.exe,
# the MSIX package list, PATH lookups and the registry - and reads what it wrote: the winget install count (one retry),
# the outside-cause stop (disk) and check.json rows / blocked codes. Disk space is real (DriveInfo) and made «too small»
# with ELANOUS_KIT_MIN_FREE_GB, so the run stops at the Ubuntu step before anything touches this PC.

$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($KitPath, [ref] $tokens, [ref] $errors)
if ($errors.Count) { throw ($errors -join [Environment]::NewLine) }

# Substitute only native .NET types that cannot be mocked as PowerShell commands (same as windows-setup-restart.test.ps1).
$nativeTypes = @{
  'Security.Principal.WindowsIdentity' = 'PwshKitApi.Identity'
  'Security.Principal.WindowsPrincipal' = 'PwshKitApi.Principal'
  'Security.Principal.WindowsBuiltInRole' = 'PwshKitApi.Role'
}
$kit = Get-Content -LiteralPath $KitPath -Raw
$nodes = $ast.FindAll({
  param($node)
  ($node -is [System.Management.Automation.Language.TypeExpressionAst] -or
   $node -is [System.Management.Automation.Language.TypeConstraintAst]) -and
    $nativeTypes.ContainsKey($node.TypeName.FullName)
}, $true) | Sort-Object { $_.Extent.StartOffset } -Descending
foreach ($node in $nodes) {
  $kit = $kit.Remove($node.Extent.StartOffset, $node.Extent.Text.Length).Insert(
    $node.Extent.StartOffset, '[' + $nativeTypes[$node.TypeName.FullName] + ']')
}
$setup = [scriptblock]::Create($kit)

Add-Type -TypeDefinition @'
namespace PwshKitApi {
  public class Identity {
    public bool IsSystem { get { return false; } }
    public static Identity GetCurrent() { return new Identity(); }
  }
  public enum Role { Administrator }
  public class Principal {
    public Principal(Identity identity) {}
    public bool IsInRole(Role role) { return true; }
  }
}
'@

# ---- the outside world ---------------------------------------------------------------------------------------------
function Get-Command($Name, $ErrorAction) {
  switch ($Name) {
    'winget.exe' { return [pscustomobject]@{ Source = 'winget.exe' } }
    'Get-AppxPackage' { return [pscustomobject]@{ Name = 'Get-AppxPackage' } }
    'pwsh.exe' {
      # A file version that is not the runtime version: Find-PowerShell7 must ask pwsh itself.
      if ($script:pathPwsh) { return [pscustomobject]@{ Source = $script:pathPwsh; Version = [version]$script:pathFileVersion } }
      return $null
    }
    default { return $null }
  }
}
# Windows PowerShell 5.1 hands the package Version over as a string.
function Get-AppxPackage($Name, $ErrorAction) {
  if ($Name -eq 'Microsoft.PowerShell' -and $script:pwshInstalled) { return [pscustomobject]@{ Name = 'Microsoft.PowerShell'; Version = '7.7.1.0' } }
}
function Test-Path($Path, $LiteralPath) {
  if ($Path -like 'HKCU:*') { return $true }
  if ($LiteralPath -like '*\PowerShell\7\pwsh.exe') { return $false }
  if ($LiteralPath) { return Microsoft.PowerShell.Management\Test-Path -LiteralPath $LiteralPath }
  return Microsoft.PowerShell.Management\Test-Path -Path $Path
}
function New-ItemProperty($Path, $Name, $Value, $PropertyType, [switch] $Force, $ErrorAction) { }
function Get-ItemProperty($Path, $Name, $ErrorAction) {
  if ($Name -eq 'UbuntuInsightsConsent') { return @{ UbuntuInsightsConsent = 0 } }
}
function Get-ChildItem($LiteralPath, $ErrorAction) { } # no distribution in this account
function Start-Process {
  param($FilePath, $ArgumentList, [switch] $NoNewWindow, [switch] $PassThru,
        $RedirectStandardInput, $RedirectStandardOutput, $RedirectStandardError)
  $line = "$FilePath $($ArgumentList -join ' ')"
  $text = ''
  $code = 0
  if ($line -like 'winget.exe source update*' -or $line -like 'winget.exe settings --enable*') { $code = 0 }
  elseif ($line -like 'winget.exe install --id Microsoft.PowerShell -e *') {
    $script:installCalls++
    if ($script:installWorks) { $script:pwshInstalled = $true } else { $code = 1 }
  }
  elseif ($line -eq 'wsl.exe --version') { $code = 0 }
  elseif ($line -eq 'wsl.exe -l -v') { $text = "  NAME      STATE           VERSION`r`n" }
  else { $script:unexpected += $line; $code = 1 }
  if ($RedirectStandardOutput) { Microsoft.PowerShell.Management\Set-Content -LiteralPath $RedirectStandardOutput -Value $text -NoNewline }
  if ($RedirectStandardError -and $line -like 'winget.exe install --id Microsoft.PowerShell -e *' -and $code -ne 0) {
    # CP949 "preparation complete", followed by UTF-8 "installation failed"; independent literal bytes.
    [IO.File]::WriteAllBytes($RedirectStandardError, [byte[]](0xc1,0xd8,0xba,0xf1,0x20,0xbf,0xcf,0xb7,0xe1,0x0a,0xec,0x84,0xa4,0xec,0xb9,0x98,0x20,0xec,0x8b,0xa4,0xed,0x8c,0xa8,0x0a))
  }
  $process = [pscustomobject]@{ ExitCode = $code; Handle = 1 }
  $process | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value { if ($args.Count) { return $true } }
  return $process
}

$env:ELANOUS_KIT_MODE = 'setup'
$env:ELANOUS_KIT_INSTALL_APPS = ''
$env:ELANOUS_KIT_NO_RESTART = '1'
$env:ELANOUS_KIT_SKIP_PWSH = ''
$env:ELANOUS_WSL_DISTRO = 'Ubuntu'
$env:ELANOUS_KIT_MIN_FREE_GB = '100000'
$root = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid())
$fakePwsh = Join-Path $root 'bin'
New-Item -ItemType Directory -Force -Path $fakePwsh | Out-Null
Microsoft.PowerShell.Management\Set-Content -LiteralPath (Join-Path $fakePwsh 'pwsh6.ps1') -Value "Write-Output '6.2.7'"
Microsoft.PowerShell.Management\Set-Content -LiteralPath (Join-Path $fakePwsh 'pwsh7.ps1') -Value "Write-Output '7.4.6'"

# name, PowerShell 7 already installed, winget install works, pwsh on PATH (its file version), expected installs, PowerShell row, blocked codes
$scenarios = @(
  @{ name = 'missing-then-installed'; installed = $false; works = $true; path = $null; installs = 1; row = 'OK'; blocked = @('disk') },
  @{ name = 'winget-fails-twice'; installed = $false; works = $false; path = $null; installs = 2; row = 'FAIL'; blocked = @('disk', 'winget') },
  @{ name = 'already-installed'; installed = $true; works = $true; path = $null; installs = 0; row = 'OK'; blocked = @('disk') },
  @{ name = 'path-file-7-runtime-6'; installed = $false; works = $false; path = 'pwsh6.ps1'; file = '7.0.0.0'; installs = 2; row = 'FAIL'; blocked = @('disk', 'winget') },
  @{ name = 'path-file-6-runtime-7'; installed = $false; works = $false; path = 'pwsh7.ps1'; file = '6.0.0.0'; installs = 0; row = 'OK'; blocked = @('disk') },
  @{ name = 'path-alias-0-runtime-7'; installed = $false; works = $false; path = 'pwsh7.ps1'; file = '0.0.0.0'; installs = 0; row = 'OK'; blocked = @('disk') }
)
$failures = @()
$originalCulture = [Threading.Thread]::CurrentThread.CurrentCulture
[Threading.Thread]::CurrentThread.CurrentCulture = [cultureinfo]::GetCultureInfo('ko-KR')
try {
  foreach ($s in $scenarios) {
    $env:LOCALAPPDATA = Join-Path $root $s.name
    $script:pwshInstalled = $s.installed
    $script:installWorks = $s.works
    $script:pathPwsh = if ($s.path) { Join-Path $fakePwsh $s.path } else { $null }
    $script:pathFileVersion = if ($s.file) { $s.file } else { '0.0.0.0' }
    $script:installCalls = 0
    $script:unexpected = @()
    $script:ElanousKitWingetReady = $false
    & $setup *> $null
    $state = Join-Path $env:LOCALAPPDATA 'Elanous/setup-kit'
    $log = Get-Content -LiteralPath (Join-Path $state 'setup.log') -Raw
    $check = Get-Content -LiteralPath (Join-Path $state 'check.json') -Raw | ConvertFrom-Json
    $blocked = @($check.blocked | Sort-Object)
    $why = @()
    if ($script:installCalls -ne $s.installs) { $why += "winget installs $($script:installCalls), expected $($s.installs)" }
    if ($check.rows.PowerShell[0] -ne $s.row) { $why += "PowerShell row $($check.rows.PowerShell[0]), expected $($s.row)" }
    if (($blocked -join ',') -ne (($s.blocked | Sort-Object) -join ',')) { $why += "blocked [$($blocked -join ',')], expected [$($s.blocked -join ',')]" }
    if ($check.rows.WSL[0] -ne 'OK' -or $check.rows.Ubuntu[0] -ne 'FAIL') { $why += "WSL/Ubuntu rows $($check.rows.WSL[0])/$($check.rows.Ubuntu[0])" }
    $names = @($check.rows.PSObject.Properties.Name)
    if (($names[0..2] -join ',') -ne 'WSL,Ubuntu,PowerShell') { $why += "row order $($names -join ',')" }
    # The run went on past PowerShell 7 and stopped on the outside cause (the desktop's fail line).
    if ($log -notmatch 'Not enough free disk space for Ubuntu \(\d+ GB free, 100000 GB needed\) - stopping here\.') { $why += 'no disk stop line' }
    if ($s.row -eq 'FAIL' -and $log -notmatch 'PowerShell 7 could not be installed \(winget exit 1\) - setup goes on without it\.') { $why += 'no PowerShell 7 guidance line' }
    if ($s.name -eq 'winget-fails-twice') {
      if ($env:ELANOUS_SIM_SETUP_LOG) { Copy-Item -LiteralPath (Join-Path $state 'setup.log') -Destination $env:ELANOUS_SIM_SETUP_LOG -Force }
      $messages = @($log -split "`r?`n" | ForEach-Object { $_ -replace '^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d ', '' })
      $oldExpected = -join ([char[]](0xc900,0xbe44,0x20,0xc644,0xb8cc))
      $utfExpected = -join ([char[]](0xc124,0xce58,0x20,0xc2e4,0xd328))
      if (@($messages | Where-Object { $_ -ceq $oldExpected }).Count -ne 2) { $why += 'CP949 error line did not match twice' }
      if (@($messages | Where-Object { $_ -ceq $utfExpected }).Count -ne 2) { $why += 'UTF-8 error line did not match twice' }
    }
    if ($script:unexpected.Count) { $why += "unexpected native commands: $($script:unexpected -join ' | ')" }
    if ($why.Count) { $failures += "$($s.name): $($why -join '; ')" } else { Write-Output "ok $($s.name)" }
  }
} finally {
  [Threading.Thread]::CurrentThread.CurrentCulture = $originalCulture
  Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
if ($failures.Count) { throw ($failures -join [Environment]::NewLine) }
