param([Parameter(Mandatory)][string] $KitPath)
# The Ubuntu a person already had is never taken for a new one. Runs the real kit (its normal entry point) with only the
# outside world mocked: wsl.exe, this account's WSL list in the registry, and the time between two tries. The mocked "make the
# Linux user" step ends with an error, so every run stops right after the first change it wants to make in Ubuntu.

$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($KitPath, [ref] $tokens, [ref] $errors)
if ($errors.Count) { throw ($errors -join [Environment]::NewLine) }

# Substitute only native .NET types that cannot be mocked as PowerShell commands (same as windows-setup-restart.test.ps1).
$nativeTypes = @{
  'Security.Principal.WindowsIdentity' = 'UbuntuKitApi.Identity'
  'Security.Principal.WindowsPrincipal' = 'UbuntuKitApi.Principal'
  'Security.Principal.WindowsBuiltInRole' = 'UbuntuKitApi.Role'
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
namespace UbuntuKitApi {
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
function Get-Command($Name, $ErrorAction) { return $null }
function Get-AppxPackage($Name, $ErrorAction) { }
function Start-Sleep($Seconds) { }
function Test-Path($Path, $LiteralPath) {
  if ($Path -like 'HKCU:*') { return $true }
  if ($Path -like 'HKLM:*') { return $false }
  if ($LiteralPath) { return Microsoft.PowerShell.Management\Test-Path -LiteralPath $LiteralPath }
  return Microsoft.PowerShell.Management\Test-Path -Path $Path
}
function New-ItemProperty($Path, $Name, $Value, $PropertyType, [switch] $Force, $ErrorAction) { }
function Get-ChildItem($LiteralPath, $ErrorAction) {
  if ($LiteralPath -notlike 'HKCU:*Lxss') { throw "unexpected folder $LiteralPath" }
  if ($script:pc.id) { return [pscustomobject]@{ PSPath = 'lxss'; PSChildName = $script:pc.id } }
}
function Get-ItemProperty($Path, $LiteralPath, $Name, $ErrorAction) {
  if ($Name -eq 'UbuntuInsightsConsent') { return @{ UbuntuInsightsConsent = 0 } }
  if ($LiteralPath -eq 'lxss') { return [pscustomobject]@{ DistributionName = 'Ubuntu' } }
}
function Start-Process {
  param($FilePath, $ArgumentList, [switch] $NoNewWindow, [switch] $PassThru,
        $RedirectStandardInput, $RedirectStandardOutput, $RedirectStandardError)
  $line = "$FilePath $($ArgumentList -join ' ')"
  $text = ''
  $code = 0
  if ($line -eq 'wsl.exe --version') { }
  elseif ($line -eq 'wsl.exe -l -v') {
    # wsl.exe ends with an error for "no distribution" too.
    if ($script:pc.listFails -gt 0) { $script:pc.listFails--; $code = -1 }
    elseif (-not $script:pc.id) { $code = -1 }
    else { $text = "  NAME      STATE           VERSION`r`n* Ubuntu    Stopped         $($script:pc.version)`r`n" }
  }
  elseif ($line -like 'wsl.exe --install -d Ubuntu --no-launch*') {
    $script:did += 'install'
    if ($script:pc.id) { $code = -1 } else { $script:pc.id = $script:pc.fresh; $script:pc.users = @('root'); $script:pc.version = 2 }
  }
  elseif ($line -eq 'wsl.exe -d Ubuntu -u root --exec /bin/true') { }
  elseif ($line -eq 'wsl.exe -d Ubuntu -u root --exec test -d /mnt/c/Windows') { if ($script:pc.elsewhere) { $code = 1 } }
  elseif ($line -eq 'wsl.exe -d Ubuntu --exec id -un') {
    $user = $script:pc.users[0]
    if ($script:pc.users.Count -gt 1) { $script:pc.users = @($script:pc.users[1..($script:pc.users.Count - 1)]) }
    if ($user) { $text = "$user`n" } else { $code = 1 }
  }
  elseif ($line -like 'wsl.exe --set-version Ubuntu 2') { $script:did += 'convert' }
  elseif ($line -like 'wsl.exe --set-default Ubuntu') { $script:did += 'default' }
  elseif ($line -match 'echo ([A-Za-z0-9+/=]+) \| base64 -d \| bash') {
    $bash = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Matches[1]))
    if ($bash -match 'useradd --create-home') {
      $script:did += 'user ' + [regex]::Match($bash, '(?m)^u=(.*)$').Groups[1].Value
      $code = 1
    } elseif ($bash -match '(?m)^echo "user=') { $text = "user=root`n" }
    else { $script:did += 'unexpected script'; $code = 1 }
  }
  else { $script:did += "unexpected: $line"; $code = 1 }
  if ($RedirectStandardOutput) { Microsoft.PowerShell.Management\Set-Content -LiteralPath $RedirectStandardOutput -Value $text -NoNewline }
  $process = [pscustomobject]@{ ExitCode = $code; Handle = 1 }
  $process | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value { if ($args.Count) { return $true } }
  return $process
}

$env:ELANOUS_KIT_MODE = 'setup'
$env:ELANOUS_KIT_INSTALL_APPS = ''
$env:ELANOUS_KIT_NO_RESTART = '1'
$env:ELANOUS_KIT_SKIP_PWSH = '1'
$env:ELANOUS_WSL_DISTRO = 'Ubuntu'
$env:ELANOUS_KIT_MIN_FREE_GB = '0'
$env:USERNAME = 'Walker'
$env:SystemRoot = 'C:\Windows'
$mine = '{11111111-1111-1111-1111-111111111111}'
$ours = '{22222222-2222-2222-2222-222222222222}'
$again = '{33333333-3333-3333-3333-333333333333}'

# The PC before the run - what the kit did in Ubuntu, in order - the sentence it stopped with ('' = it did not stop on Ubuntu).
# A run with `after` goes on in the same state folder: the second pass of the kit, after the Windows restart.
$none = 'Nothing in it was changed'
$scenarios = @(
  @{ name = 'ordinary-kim'; pc = @{ id = $mine; users = @('kim') }; did = 'default,user kim'; stop = '' },
  @{ name = 'kim-on-wsl-1'; pc = @{ id = $mine; users = @('kim'); version = 1 }; did = 'convert,default,user kim'; stop = '' },
  @{ name = 'id-fails-once'; pc = @{ id = $mine; users = @('', 'kim') }; did = 'default,user kim'; stop = '' },
  @{ name = 'id-fails'; pc = @{ id = $mine; users = @('', '') }; did = ''; stop = "did not say which user it opens with. $none" },
  @{ name = 'opens-as-root'; pc = @{ id = $mine; users = @('root'); version = 1 }; did = ''; stop = "opens as root, without an ordinary Linux user. $none" },
  @{ name = 'opens-as-Kim.Lee'; pc = @{ id = $mine; users = @('Kim.Lee') }; did = ''; stop = "opens as 'Kim.Lee'. Setup can only use a name in small letters, digits, _ and -. $none" },
  @{ name = 'drives-elsewhere'; pc = @{ id = $mine; users = @('kim'); version = 1; elsewhere = 1 }; did = ''; code = 'drives'; stop = "does not show the Windows drives under /mnt. $none" },
  @{ name = 'list-fails-once'; pc = @{ id = $mine; users = @('kim'); listFails = 1 }; did = 'default,user kim'; stop = '' },
  @{ name = 'list-fails'; pc = @{ id = $mine; users = @('kim'); listFails = 99 }; did = ''; stop = 'it is not known whether Ubuntu is there. Nothing was installed' },
  @{ name = 'fresh'; pc = @{ id = ''; fresh = $ours; users = @() }; did = 'install,default,user walker'; stop = '' },
  @{ name = 'fresh-after-restart'; after = 'fresh'; pc = @{ id = $ours; users = @('root') }; did = 'default,user walker'; stop = '' },
  @{ name = 'other-ubuntu-after-ours'; after = 'fresh'; pc = @{ id = $again; users = @('root') }; did = ''; stop = "opens as root, without an ordinary Linux user. $none" }
)
$root = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid())
$failures = @()
try {
  foreach ($s in $scenarios) {
    $env:LOCALAPPDATA = Join-Path $root $(if ($s.after) { $s.after } else { $s.name })
    $state = Join-Path $env:LOCALAPPDATA 'Elanous/setup-kit'
    Remove-Item -LiteralPath (Join-Path $state 'setup.log') -Force -ErrorAction SilentlyContinue
    $script:pc = @{ version = 2; listFails = 0 }
    foreach ($key in $s.pc.Keys) { $script:pc[$key] = $s.pc[$key] }
    $script:did = @()
    & $setup *> $null
    $log = Get-Content -LiteralPath (Join-Path $state 'setup.log') -Raw
    $check = Get-Content -LiteralPath (Join-Path $state 'check.json') -Raw | ConvertFrom-Json
    $why = @()
    if (($script:did -join ',') -cne $s.did) { $why += "did [$($script:did -join ',')], expected [$($s.did)]" }
    $said = $log.Contains(' - stopping here.')
    if ($s.stop) {
      if (-not $log.Contains("$($s.stop) - stopping here.")) { $why += 'not the expected sentence' }
      if (@($check.blocked) -notcontains $(if ($s.code) { $s.code } else { 'ubuntu' })) { $why += "blocked [$(@($check.blocked) -join ',')]" }
    } elseif ($said) { $why += 'stopped on Ubuntu' }
    if ($why.Count) { $failures += "$($s.name): $($why -join '; ')" } else { Write-Output "ok $($s.name)" }
  }
} finally {
  Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
if ($failures.Count) { throw ($failures -join [Environment]::NewLine) }
