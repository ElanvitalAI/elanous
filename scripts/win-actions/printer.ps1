$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
  $request = [Console]::In.ReadToEnd() | ConvertFrom-Json -ErrorAction Stop
  if ($null -eq $request -or $request -isnot [pscustomobject] -or @($request.PSObject.Properties).Count -ne 0) { throw 'Expected an empty JSON object.' }
  $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
  if (-not $identity) { throw 'Cannot determine the signed-in person.' }
  $defaults = @(Get-CimInstance Win32_Printer -Filter 'Default=True' -ErrorAction Stop)
  $managed = (Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Windows' -Name LegacyDefaultPrinterMode -ErrorAction Stop).LegacyDefaultPrinterMode -eq 0
  $printers = @(Get-Printer -ErrorAction Stop | ForEach-Object {
    $printer = $_
    $jobs = @(Get-PrintJob -PrinterName $printer.Name -ErrorAction Stop | ForEach-Object {
      $own = $_.UserName -and [string]::Equals($_.UserName, $identity, [StringComparison]::OrdinalIgnoreCase)
      $job = @{ id = $_.ID; state = [string]$_.JobStatus; own = [bool]$own }
      if ($own) { $job.document = $_.DocumentName }
      $job
    })
    $duplicates = @($jobs | Where-Object { $_.own -and $_.document } | Group-Object document | Where-Object { $_.Count -gt 2 } | ForEach-Object { $_.Name })
    $isDefault = @($defaults | Where-Object { $_.Name -eq $printer.Name }).Count -gt 0
    @{ name = $printer.Name; state = [string]$printer.PrinterStatus; default = $isDefault; virtualDefault = [bool]($isDefault -and $printer.Name -match 'PDF|Fax'); jobs = $jobs; duplicateDocuments = $duplicates }
  })
  $response = @{ ok = $true; result = @{ printers = $printers; windowsManagesDefault = [bool]$managed } }
} catch {
  $response = @{ ok = $false; error = @{ code = 'printer_read_failed'; message = 'Unable to read printer information.' } }
}
ConvertTo-Json -InputObject $response -Depth 8 -Compress
