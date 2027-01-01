$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    if (-not ($request.path -is [string]) -or [string]::IsNullOrWhiteSpace($request.path)) { throw 'A file path is required.' }
    $file = Get-Item -LiteralPath $request.path -Force
    if ($file.PSIsContainer) { throw 'The path must name one file.' }
    $policies = @(Get-ExecutionPolicy -List)
    $effective = $policies | Where-Object { $_.ExecutionPolicy -ne 'Undefined' } | Select-Object -First 1
    if (-not $effective) { throw 'The effective execution policy could not be determined.' }
    $policy = [string]$effective.ExecutionPolicy
    $scope = [string]$effective.Scope
    if ($policy -notin @('Restricted', 'AllSigned', 'RemoteSigned', 'Unrestricted', 'Bypass', 'Default')) { throw 'The effective execution policy is unknown.' }
    if ($policy -eq 'Default') { throw 'The default execution policy cannot be determined for this machine.' }
    $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
    $status = [string]$signature.Status
    if ($status -notin @('Valid', 'NotSigned', 'HashMismatch', 'NotTrusted')) { throw "Signature inspection returned an indeterminate status: $status" }
    $signer = if ($signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { $null }
    $zone = $null
    $origin = $null
    $stream = Get-Item -LiteralPath $file.FullName -Stream 'Zone.Identifier' -ErrorAction SilentlyContinue -ErrorVariable streamError
    if ($streamError -and @($streamError | Where-Object { $_.Exception -isnot [System.Management.Automation.ItemNotFoundException] -and $_.Exception -isnot [System.IO.FileNotFoundException] }).Count -gt 0) { throw 'Could not inspect the download mark.' }
    if ($stream) {
        $metadata = Get-Content -LiteralPath $file.FullName -Stream 'Zone.Identifier' -ErrorAction Stop
        $zoneLine = @($metadata | Where-Object { $_ -match '^ZoneId=([0-9]+)$' } | Select-Object -First 1)
        if ($zoneLine.Count -ne 1) { throw 'The download mark has no readable zone.' }
        $zone = [int]($zoneLine[0] -replace '^ZoneId=', '')
        $originLine = @($metadata | Where-Object { $_ -match '^HostUrl=' } | Select-Object -First 1)
        if ($originLine.Count) { $origin = $originLine[0].Substring(8) }
    }
    $language = [string]$ExecutionContext.SessionState.LanguageMode
    $events = @()
    foreach ($log in @('Microsoft-Windows-AppLocker/MSI and Script', 'Microsoft-Windows-CodeIntegrity/Operational')) {
        try {
            $items = @(Get-WinEvent -FilterHashtable @{ LogName = $log; Id = @(8004, 8029, 3077) } -ErrorAction Stop)
            foreach ($event in $items) {
                $xml = [xml]$event.ToXml()
                $values = @($xml.Event.EventData.Data | ForEach-Object { if ($_ -is [string]) { $_ } else { $_.'#text' } })
                if (@($values | Where-Object { $_ -and [string]::Equals([string]$_, $file.FullName, [StringComparison]::OrdinalIgnoreCase) }).Count) {
                    $events += @{ log = $log; id = $event.Id; time = $event.TimeCreated.ToUniversalTime().ToString('o') }
                }
            }
        } catch {
            if ($_.FullyQualifiedErrorId -notmatch '^NoMatchingEventsFound') { throw "Cannot inspect application-control events in $log. $($_.Exception.Message)" }
        }
    }
    $reasons = [System.Collections.Generic.List[object]]::new()
    $managed = $scope -in @('MachinePolicy', 'UserPolicy')
    if ($events.Count) { $reasons.Add(@{ code = 'application_control'; advice = 'A recorded application-control block names this file. Ask IT to review the event; it may not describe the latest attempt.' }) }
    if ($policy -eq 'Restricted') {
        $reasons.Add(@{ code = $(if ($managed) { 'company_restriction' } else { 'policy_restriction' }); advice = 'The effective execution policy blocks scripts. Ask your administrator; do not change the policy to bypass it.' })
    }
    $requiresSignature = $policy -eq 'AllSigned' -or ($policy -eq 'RemoteSigned' -and $null -ne $zone -and $zone -ge 3)
    if ($requiresSignature -and $status -eq 'HashMismatch') { $reasons.Add(@{ code = 'altered_signature'; advice = 'The signature does not match the file. Obtain an unmodified copy from its publisher.' }) }
    if ($requiresSignature -and $status -eq 'NotTrusted') { $reasons.Add(@{ code = 'untrusted_signer'; advice = 'The signer is not trusted. Ask IT to verify the publisher; do not change trust yourself.' }) }
    if ($policy -eq 'AllSigned' -and $status -eq 'NotSigned') { $reasons.Add(@{ code = $(if ($managed) { 'company_restriction' } else { 'policy_restriction' }); advice = 'The effective policy requires a signed script. Ask the publisher or IT for a signed copy.' }) }
    if ($policy -eq 'RemoteSigned' -and $null -ne $zone -and $zone -ge 3 -and $status -eq 'NotSigned') { $reasons.Add(@{ code = 'downloaded_file'; advice = 'This unsigned downloaded file is restricted. Inspect its origin and contents before considering removal of its download mark.' }) }
    if ($language -ne 'FullLanguage') { $reasons.Add(@{ code = 'language_restriction'; advice = 'The current language mode can restrict script operations. Ask IT before changing application controls.' }) }
    if ($reasons.Count -eq 0) { $reasons.Add(@{ code = 'no_detected_restriction'; advice = 'No restriction was detected from the inspected evidence. Check the exact error and ask IT if the problem persists.' }) }
    $response = @{ ok = $true; result = @{ path = $file.FullName; policy = $policy; policyScope = $scope; zone = $zone; origin = $origin; signatureStatus = $status; signer = $signer; languageMode = $language; applicationControlEvents = @($events); reasons = @($reasons.ToArray()) } }
} catch {
    $response = @{ ok = $false; error = @{ code = 'inspection_failed'; message = $_.Exception.Message } }
}
ConvertTo-Json -InputObject $response -Depth 8 -Compress
