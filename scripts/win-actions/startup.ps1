$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json -ErrorAction Stop
    if ($request -isnot [pscustomobject] -or @($request.PSObject.Properties).Count -ne 0) {
        throw 'Expected an empty JSON object.'
    }
    $entries = @()
    function Get-RunFileMetadata($command) {
        $metadata = @{ maker = $null; added = $null; fileStatus = 'unknown'; executable = $null }
        if ($command -isnot [string]) { return $metadata }
        $expanded = [Environment]::ExpandEnvironmentVariables($command.Trim())
        # Only classify unambiguous absolute executable paths; never run a startup command.
        if ($expanded -match '^"([A-Za-z]:\\[^"\r\n]+\.(?:exe|com|bat|cmd|ps1|vbs|js|wsf|msc))"(?:\s|$)' -or $expanded -match '^([A-Za-z]:\\[^\s"\r\n]+\.(?:exe|com|bat|cmd|ps1|vbs|js|wsf|msc))(?:\s|$)') {
            $path = $Matches[1]
            $metadata.executable = $path
            try {
                $item = Get-Item -LiteralPath $path -ErrorAction Stop
                $metadata.fileStatus = 'present'
                if ($item.VersionInfo.CompanyName) { $metadata.maker = $item.VersionInfo.CompanyName }
                if (-not $metadata.maker) {
                    try {
                        $signature = Get-AuthenticodeSignature -LiteralPath $path -ErrorAction Stop
                        if ($signature.Status -eq 'Valid' -and $signature.SignerCertificate) {
                            $metadata.maker = $signature.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
                        }
                    } catch { $metadata.maker = $null }
                }
            } catch [System.Management.Automation.ItemNotFoundException] { $metadata.fileStatus = 'missing' }
            catch { $metadata.fileStatus = 'unknown' }
        }
        return $metadata
    }
    function Get-OptionalRegistryKey($path) {
        try { return Get-Item -LiteralPath $path -ErrorAction Stop }
        catch [System.Management.Automation.ItemNotFoundException] { return $null }
    }
    foreach ($hive in @('HKCU', 'HKLM')) {
        $run = "${hive}:\Software\Microsoft\Windows\CurrentVersion\Run"
        $approved = "${hive}:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
        $key = Get-OptionalRegistryKey $run
        if ($null -ne $key) {
            $approvalKey = Get-OptionalRegistryKey $approved
            foreach ($name in $key.GetValueNames()) {
                $value = $key.GetValue($name, $null, 'DoNotExpandEnvironmentNames')
                $state = 'unknown'
                if ($null -ne $approvalKey) {
                    $bytes = $approvalKey.GetValue($name, $null)
                    if ($null -eq $bytes) { $state = 'enabled' }
                    elseif ($bytes -is [byte[]] -and $bytes.Length -eq 12) {
                        if ($bytes[0] -eq 2) { $state = 'enabled' }
                        elseif ($bytes[0] -eq 3) { $state = 'disabled' }
                    }
                } else { $state = 'enabled' }
                $metadata = Get-RunFileMetadata $value
                $entries += @{ name = $name; command = $value; source = "$hive Run"; location = $run; state = $state; maker = $metadata.maker; added = $metadata.added; fileStatus = $metadata.fileStatus; executable = $metadata.executable }
            }
        }
    }
    foreach ($folder in @(
        @{ hive = 'HKCU'; value = 'Startup'; source = 'User startup folder' },
        @{ hive = 'HKLM'; value = 'Common Startup'; source = 'All users startup folder' }
    )) {
        $shellKey = "$($folder.hive):\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders"
        $path = [Environment]::ExpandEnvironmentVariables((Get-ItemPropertyValue -LiteralPath $shellKey -Name $folder.value))
        if ([string]::IsNullOrWhiteSpace($path)) { throw "Startup folder location is unavailable: $($folder.source)" }
        # A missing or inaccessible startup folder is not evidence of an empty inventory.
        $approved = "$($folder.hive):\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder"
        $approvalKey = Get-OptionalRegistryKey $approved
        foreach ($file in @(Get-ChildItem -LiteralPath $path -File -Force)) {
            $state = 'enabled'
            if ($null -ne $approvalKey) {
                $bytes = $approvalKey.GetValue($file.Name, $null)
                if ($null -ne $bytes) {
                    $state = 'unknown'
                    if ($bytes -is [byte[]] -and $bytes.Length -eq 12) {
                        if ($bytes[0] -eq 2) { $state = 'enabled' }
                        elseif ($bytes[0] -eq 3) { $state = 'disabled' }
                    }
                }
            }
            $metadata = Get-RunFileMetadata $null
            if ($file.Extension -ieq '.lnk') {
                try {
                    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($file.FullName)
                    $target = $shortcut.TargetPath
                    if ($target -is [string] -and $target -match '^[A-Za-z]:\\[^"\r\n]+\.exe$') { $metadata = Get-RunFileMetadata ('"' + $target + '"') }
                } catch { $metadata = Get-RunFileMetadata $null }
            } elseif ($file.FullName -match '^[A-Za-z]:\\[^"\r\n]+\.exe$') {
                $metadata = Get-RunFileMetadata ('"' + $file.FullName + '"')
            }
            $added = if ($file.CreationTimeUtc -is [datetime]) { $file.CreationTimeUtc.ToString('o') } else { $null }
            $entries += @{ name = $file.Name; source = $folder.source; location = $file.FullName; state = $state; added = $added; addedSource = if ($added) { 'startup file creation' } else { $null }; maker = $metadata.maker; fileStatus = $metadata.fileStatus; executable = $metadata.executable }
        }
    }
    foreach ($task in @(Get-ScheduledTask)) {
        $signIn = @($task.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' })
        if ($signIn.Count -eq 0) { continue }
        $state = 'unknown'
        if ($task.Settings.Enabled -eq $false) { $state = 'disabled' }
        elseif ($task.Settings.Enabled -eq $true) {
            $enabledTriggers = @($signIn | Where-Object { $_.Enabled -eq $true })
            $unknownTriggers = @($signIn | Where-Object { $_.Enabled -ne $true -and $_.Enabled -ne $false })
            if ($enabledTriggers.Count -gt 0) { $state = 'enabled' }
            elseif ($unknownTriggers.Count -eq 0) { $state = 'disabled' }
        }
        $actions = @($task.Actions)
        $metadata = Get-RunFileMetadata $null
        if ($actions.Count -eq 1 -and $actions[0].Execute -is [string]) {
            $executable = [Environment]::ExpandEnvironmentVariables($actions[0].Execute.Trim())
            if ($executable -match '^[A-Za-z]:\\[^"\r\n]+\.(?:exe|com|bat|cmd|ps1|vbs|js|wsf|msc)$') { $metadata = Get-RunFileMetadata ('"' + $executable + '"') }
        }
        $registrationAuthor = $null
        $added = $null
        try {
            [xml]$taskDefinition = Export-ScheduledTask -TaskName $task.TaskName -TaskPath $task.TaskPath -ErrorAction Stop
            $registrationAuthor = $taskDefinition.Task.RegistrationInfo.Author
            $registrationDate = $taskDefinition.Task.RegistrationInfo.Date
            if ($registrationDate) {
                $date = [datetimeoffset]::MinValue
                if ([datetimeoffset]::TryParse([string]$registrationDate, [ref]$date)) { $added = $date.ToString('o') }
            }
        } catch { $registrationAuthor = $null; $added = $null }
        $maker = if ($metadata.maker) { $metadata.maker } elseif ($registrationAuthor) { [string]$registrationAuthor } else { $null }
        $entries += @{ name = $task.TaskName; source = 'Sign-in task'; location = $task.TaskPath; taskPath = $task.TaskPath; state = $state; maker = $maker; added = $added; addedSource = if ($added) { 'task registration' } else { $null }; fileStatus = $metadata.fileStatus; executable = $metadata.executable; command = $null }
    }
    @{ ok = $true; result = @{ entries = @($entries); complete = $false } } | ConvertTo-Json -Depth 6 -Compress
} catch {
    @{ ok = $false; error = @{ code = 'startup-read-failed'; message = $_.Exception.Message } } | ConvertTo-Json -Depth 6 -Compress
}
