$ErrorActionPreference = 'Stop'
$inputObject = [Console]::In.ReadToEnd() | ConvertFrom-Json
if (-not $inputObject.path) { throw 'input.path is required' }
$folder = Get-Item -LiteralPath $inputObject.path
if (-not $folder.PSIsContainer) { throw 'input.path must name a folder' }
$items = @(Get-ChildItem -LiteralPath $folder.FullName -Force | Select-Object Name, Length, LastWriteTime, PSIsContainer)
ConvertTo-Json -InputObject $items -Depth 5 -Compress
