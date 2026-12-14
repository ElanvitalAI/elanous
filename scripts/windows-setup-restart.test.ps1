param([Parameter(Mandatory)][string] $KitPath)

$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($KitPath, [ref] $tokens, [ref] $errors)
if ($errors.Count) { throw ($errors -join [Environment]::NewLine) }

# Substitute only native .NET types that cannot be mocked as PowerShell commands.
# Leave the complete script body and its normal entry point intact.
$nativeTypes = @{
  'Security.Principal.WindowsIdentity' = 'SetupApi.Identity'
  'Security.Principal.WindowsPrincipal' = 'SetupApi.Principal'
  'Security.Principal.WindowsBuiltInRole' = 'SetupApi.Role'
  'Environment' = 'SetupApi.Environment'
  'System.Windows.Forms.MessageBox' = 'SetupApi.MessageBox'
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
namespace SetupApi {
  public class Identity {
    public bool IsSystem { get { return false; } }
    public static Identity GetCurrent() { return new Identity(); }
  }
  public enum Role { Administrator }
  public class Principal {
    public Principal(Identity identity) {}
    public bool IsInRole(Role role) { return true; }
  }
  public static class Environment {
    public static System.OperatingSystem OSVersion {
      get { return new System.OperatingSystem(System.PlatformID.Win32NT, new System.Version(10, 0, 22631)); }
    }
  }
  public static class MessageBox {
    public static string Answer;
    public static int Calls;
    public static string Text;
    public static string Show(string text, string title, string buttons, string icon, string defaultButton, string options) {
      Calls++;
      Text = text;
      if (title != "Elanous Setup" || buttons != "YesNo" || defaultButton != "Button2")
        throw new System.InvalidOperationException("Expected a Yes/No dialog with No selected");
      return Answer;
    }
  }
}
'@
function Add-Type { param([string] $AssemblyName) }
function New-ScheduledTaskAction($Execute, $Argument) { @{ Executable = $Execute; Arguments = $Argument } }
function New-ScheduledTaskTrigger { param([switch] $AtLogOn, $User) return $AtLogOn.IsPresent }
function New-ScheduledTaskPrincipal($UserId, $LogonType, $RunLevel) { return $UserId }
function New-ScheduledTaskSettingsSet {
  param([switch] $AllowStartIfOnBatteries, [switch] $DontStopIfGoingOnBatteries, [switch] $StartWhenAvailable, $ExecutionTimeLimit)
  return $ExecutionTimeLimit
}
function Register-ScheduledTask {
  param($TaskName, $Action, $Trigger, $Principal, $Settings, [switch] $Force, $ErrorAction)
  if ($TaskName -ne 'ElanousSetupResume' -or -not $Trigger) { throw 'Expected a sign-in resume task' }
  if ($Action.Executable -ne 'powershell.exe' -or $Action.Arguments -notmatch '-WindowStyle Hidden' -or $Action.Arguments -match '-NoExit') {
    throw 'Expected a hidden, finite resume process'
  }
  $script:resumeRegistered = $true
}
function Test-Path($Path, $LiteralPath) {
  if ($Path -like 'HKCU:*') { return $true }
  if ($LiteralPath) { return Microsoft.PowerShell.Management\Test-Path -LiteralPath $LiteralPath }
  return Microsoft.PowerShell.Management\Test-Path -Path $Path
}
function New-ItemProperty($Path, $Name, $Value, $PropertyType, [switch] $Force, $ErrorAction) {
  if ($Path -like 'HKCU:*' -and $Name -eq 'OOBEComplete' -and $Value -eq 1) { $script:welcomeSuppressed = $true }
  # DESKTOP-WIN-RESUME-OPEN-APP: the app registers its own reopen (not elevated); the kit never writes RunOnce.
  if ($Path -like '*RunOnce*') { throw 'the kit wrote RunOnce (the app owns it)' }
}
function Get-ItemProperty($Path, $Name, $ErrorAction) {
  if ($Name -eq 'AllowWSL') { return @{ AllowWSL = 1 } }
}
function Get-CimInstance($ClassName, $ErrorAction) { return @{ HypervisorPresent = $true } }
function Start-Process {
  param($FilePath, $ArgumentList, [switch] $NoNewWindow, [switch] $PassThru,
        $RedirectStandardInput, $RedirectStandardOutput, $RedirectStandardError)
  $code = switch ("$FilePath $($ArgumentList -join ' ')") {
    'wsl.exe --version' {
      if (-not $script:welcomeSuppressed) { throw 'WSL ran before suppressing Welcome' }
      1
    }
    'wsl.exe --install --no-distribution' { 3010 }
    default {
      if ($FilePath -ne 'shutdown.exe' -or ($ArgumentList[0..2] -join ' ') -ne '/r /t 60') { throw "Unexpected native command: $FilePath $ArgumentList" }
      if (-not $script:resumeRegistered) { throw 'Shutdown ran before registering sign-in resume' }
      $script:shutdownCalls++
      0
    }
  }
  $process = [pscustomobject]@{ ExitCode = $code; Handle = 1 }
  $process | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value { if ($args.Count) { return $true } }
  return $process
}

$env:ELANOUS_KIT_MODE = 'setup'
$env:ELANOUS_KIT_INSTALL_APPS = ''
$env:ELANOUS_KIT_NO_RESTART = ''
# PowerShell 7 is measured and installed by its own test; this harness only follows the WSL restart path.
$env:ELANOUS_KIT_SKIP_PWSH = '1'
$root = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid())
try {
  foreach ($answer in @('No', 'Yes')) {
    $env:LOCALAPPDATA = Join-Path $root $answer
    [SetupApi.MessageBox]::Answer = $answer
    [SetupApi.MessageBox]::Calls = 0
    # What the desktop stages beside the kit before it runs it: the restart question in its language (UTF-8, one line).
    $kitState = Join-Path $env:LOCALAPPDATA 'Elanous/setup-kit'
    New-Item -ItemType Directory -Force -Path $kitState | Out-Null
    $question = 'Restart now? (staged by the app in its language)'
    [IO.File]::WriteAllText((Join-Path $kitState 'restart-prompt.txt'), $question + "`n", (New-Object Text.UTF8Encoding $false))
    $script:resumeRegistered = $false
    $script:shutdownCalls = 0
    $script:welcomeSuppressed = $false
    & $setup
    if (-not $script:resumeRegistered -or [SetupApi.MessageBox]::Calls -ne 1) {
      throw "$answer did not show confirmation and preserve sign-in resume"
    }
    $expectedCalls = if ($answer -eq 'Yes') { 1 } else { 0 }
    if ($script:shutdownCalls -ne $expectedCalls) { throw "$answer made $script:shutdownCalls shutdown calls" }
    $log = Get-Content -LiteralPath (Join-Path $env:LOCALAPPDATA 'Elanous/setup-kit/setup.log') -Raw
    $expectedMessage = if ($answer -eq 'Yes') { 'Windows restarts in 60 seconds' } else { 'Restart Windows; setup continues after you sign in.' }
    if (-not $log.Contains($expectedMessage)) { throw "$answer did not log its restart outcome" }
    if ([SetupApi.MessageBox]::Text -ne $question) { throw "$answer asked '$([SetupApi.MessageBox]::Text)', not the app's staged question" }
  }
} finally {
  Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
