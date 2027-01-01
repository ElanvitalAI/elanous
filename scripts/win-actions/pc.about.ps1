$ErrorActionPreference = 'Stop'
$null = [Console]::In.ReadToEnd()
$os = Get-CimInstance Win32_OperatingSystem
$disks = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID, FreeSpace, Size)
@{ windows = $os.Caption; version = $os.Version; architecture = $os.OSArchitecture; powershell = $PSVersionTable.PSVersion.ToString(); disks = $disks } | ConvertTo-Json -Depth 5 -Compress
