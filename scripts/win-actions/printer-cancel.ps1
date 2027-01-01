$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
  $request = [Console]::In.ReadToEnd() | ConvertFrom-Json -ErrorAction Stop
  if ($null -eq $request -or $request -isnot [pscustomobject] -or
      @($request.PSObject.Properties).Count -ne 3 -or
      $request.printer -isnot [string] -or [string]::IsNullOrWhiteSpace($request.printer) -or
      $request.document -isnot [string] -or [string]::IsNullOrWhiteSpace($request.document) -or
      ($request.id -isnot [int] -and $request.id -isnot [long]) -or
      $request.id -le 0 -or $request.id -gt [int]::MaxValue) {
    throw 'Invalid cancellation request.'
  }
  $process = Get-CimInstance Win32_Process -Filter "ProcessId=$PID" -ErrorAction Stop
  $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwner -ErrorAction Stop
  if ($owner.ReturnValue -ne 0 -or [string]::IsNullOrWhiteSpace($owner.Domain) -or [string]::IsNullOrWhiteSpace($owner.User)) { throw 'Cannot determine the signed-in person.' }
  $identity = "$($owner.Domain)\$($owner.User)"
  # Enumerate the selected queue: an unavailable queue is an error, not an absent job.
  $matches = @(Get-PrintJob -PrinterName $request.printer -ErrorAction Stop | Where-Object { $_.ID -eq $request.id })
  if ($matches.Count -eq 0) {
    $response = @{ ok = $false; error = @{ code = 'job_gone'; message = 'The selected job is no longer in the queue; nothing was removed.' } }
  } elseif ($matches.Count -ne 1 -or
      -not [string]::Equals($matches[0].UserName, $identity, [StringComparison]::OrdinalIgnoreCase) -or
      -not [string]::Equals($matches[0].DocumentName, $request.document, [StringComparison]::Ordinal)) {
    $response = @{ ok = $false; error = @{ code = 'job_mismatch'; message = 'The selected job no longer matches your document; nothing was removed.' } }
  } else {
    Remove-PrintJob -InputObject $matches[0] -ErrorAction Stop
    $response = @{ ok = $true; result = @{ printer = $request.printer; id = $request.id; document = $request.document; cancelled = $true } }
  }
} catch {
  $response = @{ ok = $false; error = @{ code = 'printer_cancel_failed'; message = 'Unable to cancel the selected print job.' } }
}
ConvertTo-Json -InputObject $response -Depth 5 -Compress
