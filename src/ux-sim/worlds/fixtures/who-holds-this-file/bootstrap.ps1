# The local Linux fixture stands in for Windows and the remote SMB filesystem.
function Get-Item {
  param([string]$LiteralPath, [switch]$Force)
  if ($LiteralPath -eq '\\server\share\Budget.xlsx') {
    return [pscustomobject]@{ FullName = $LiteralPath; Name = 'Budget.xlsx'; PSIsContainer = $false; Attributes = [IO.FileAttributes]::Normal }
  }
  Microsoft.PowerShell.Management\Get-Item -LiteralPath $LiteralPath -Force:$Force
}
function Test-Path {
  param([string]$LiteralPath)
  if ($LiteralPath -eq '\\server\share\~$Budget.xlsx') { return $true }
  Microsoft.PowerShell.Management\Test-Path -LiteralPath $LiteralPath
}
function Get-Content {
  param([string]$LiteralPath, [switch]$AsByteStream, [int]$TotalCount)
  if ($LiteralPath -eq '\\server\share\~$Budget.xlsx') { return [byte[]]@(5, 65, 108, 105, 99, 101) }
  throw 'Unexpected file read'
}
. $args[0]
