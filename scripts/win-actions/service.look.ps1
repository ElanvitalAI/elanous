$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
    $inputObject = [Console]::In.ReadToEnd() | ConvertFrom-Json
    if ($inputObject.name -isnot [string] -or [string]::IsNullOrWhiteSpace($inputObject.name)) { throw 'A service name is required' }
    $service = Get-Service -Name $inputObject.name -ErrorAction Stop
    if (@($service).Count -ne 1 -or $service.Name -ine $inputObject.name) { throw 'Expected exactly one service with that name' }
    $dependents = @($service.DependentServices | ForEach-Object { @{ name = $_.Name; state = $_.Status.ToString() } })
    # Service Control Manager events identify the affected service in their message.
    $errors = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Service Control Manager'; Level = 2 } -ErrorAction Stop | Where-Object { $_.Message -and $_.Message.IndexOf($service.DisplayName, [StringComparison]::OrdinalIgnoreCase) -ge 0 } | Select-Object TimeCreated, Id, Message)
    @{ ok = $true; result = @{ name = $service.Name; state = $service.Status.ToString(); dependents = $dependents; recentErrors = $errors } } | ConvertTo-Json -Depth 8 -Compress
} catch {
    @{ ok = $false; error = @{ code = 'service_inspection_failed'; message = $_.Exception.Message } } | ConvertTo-Json -Depth 8 -Compress
}
