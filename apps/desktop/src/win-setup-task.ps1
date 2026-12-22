# Read-only inspection, or start the same administrator-provisioned task by name.
# Provisioning owns the task ACL and the protected copy of the desktop kit.
$ErrorActionPreference = 'Stop'
$service = New-Object -ComObject Schedule.Service
$service.Connect()
try {
  $task = $service.GetFolder('\').GetTask($env:ELANOUS_TASK_NAME)
} catch {
  # GetTask wraps ERROR_FILE_NOT_FOUND in a PowerShell invocation exception.
  if ($_.Exception.GetBaseException().HResult -ne [int]0x80070002) { throw }
  'absent'
  exit
}
$definition = $task.Definition
$principal = $definition.Principal
$current = [Security.Principal.WindowsIdentity]::GetCurrent()
$kit = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Elanous\windows-setup.ps1'
$shell = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
$expected = '-NoProfile -NonInteractive -File "' + $kit + '"'
# TASK_LOGON_INTERACTIVE_TOKEN, TASK_RUNLEVEL_HIGHEST and TASK_ACTION_EXEC.
if (!$task.Enabled -or $principal.LogonType -ne 3 -or $principal.RunLevel -ne 1 -or
    $principal.UserId -notin @($current.Name, $current.User.Value) -or $definition.Actions.Count -ne 1) {
  'mismatch'
  exit
}
$action = $definition.Actions.Item(1)
if ($action.Type -ne 0 -or $action.Path -ne $shell -or $action.Arguments -cne $expected -or
    $action.WorkingDirectory -or (Get-AuthenticodeSignature -LiteralPath $shell).Status -ne 'Valid') {
  'mismatch'
  exit
}
$hash = (Get-FileHash -LiteralPath $kit -Algorithm SHA256).Hash
if ($env:ELANOUS_TASK_MODE -eq 'inspect') {
  $hash
  exit
}
# Recheck at launch. Never pass user arguments to the registered action.
if ($env:ELANOUS_TASK_MODE -ne 'run' -or !$hash -or $hash -cne $env:ELANOUS_TASK_HASH) {
  'mismatch'
  exit
}
$instance = $task.Run($null)
# Wait for this instance, not just the scheduler acknowledgement.
$id = $instance.InstanceGuid
if (!$id) { exit 1 }
while ($task.GetInstances(0) | Where-Object { $_.InstanceGuid -eq $id }) {
  Start-Sleep -Milliseconds ([int]$env:ELANOUS_TASK_POLL)
}
if ($task.LastTaskResult -ne 0) { exit 1 }
'completed'
