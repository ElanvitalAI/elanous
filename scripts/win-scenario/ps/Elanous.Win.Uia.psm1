# PowerShell 7. The caller owns the run ledger. No fallback to direct input.
function Request-ElanousUiaPlan {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9_.-]+$')][string]$PipeName,
        [Parameter(Mandatory)][string]$Window,
        [Parameter(Mandatory)][string]$Element,
        [Parameter(Mandatory)][string]$Action,
        [Parameter(Mandatory)][AllowEmptyCollection()][Collections.Generic.List[object]]$Ledger
    )

    $intent = [ordered]@{ version = 1; window = $Window; element = $Element; action = $Action }
    $frame = [Text.Encoding]::UTF8.GetBytes(($intent | ConvertTo-Json -Compress) + "`n")
    $status = 'refused'
    $reason = 'invalid'
    $hint = $null
    $pipe = [IO.Pipes.NamedPipeClientStream]::new('.', $PipeName, 'InOut', 'Asynchronous',
        [Security.Principal.TokenImpersonationLevel]::Identification)
    $deadline = [Threading.CancellationTokenSource]::new(2000)
    try {
        if ($frame.Length -le 4096) {
            $pipe.Connect(500)
            $token = $deadline.Token
            $pipe.WriteAsync($frame, 0, $frame.Length, $token).GetAwaiter().GetResult() | Out-Null
            $buffer = [byte[]]::new(64)
            $used = 0
            while ($used -lt $buffer.Length) {
                $n = $pipe.ReadAsync($buffer, $used, $buffer.Length - $used, $token).GetAwaiter().GetResult()
                if (!$n) { break }
                $used += $n
                if ($buffer[$used - 1] -eq 10) {
                    $reply = [Text.Encoding]::ASCII.GetString($buffer, 0, $used - 1)
                    switch -CaseSensitive ($reply) {
                        'v1:plan'              { $status = 'plan'; $reason = 'allowed' }
                        'v1:needs-human'       { $status = 'needs-human'; $reason = 'secure-desktop' }
                        'v1:outside-allowlist' { $reason = 'outside-allowlist' }
                        'v1:unsupervised'      { $reason = 'unsupervised' }
                        'v1:update-signature'  { $reason = 'signature'; $hint = 'Update the signed client.' }
                        'v1:update-version'    { $reason = 'version'; $hint = 'Update the client and broker.' }
                        default {
                            if (!$reply.StartsWith('v1:')) {
                                $reason = 'version'
                                $hint = 'Update the client and broker.'
                            }
                        }
                    }
                    break
                }
            }
        }
    } catch [TimeoutException], [IO.IOException], [OperationCanceledException], [UnauthorizedAccessException] {
        $status = 'needs-broker'
        $reason = 'unavailable'
    } finally {
        $pipe.Dispose()
        $deadline.Dispose()
    }
    $row = [pscustomobject]@{
        intent = $intent; status = $status; reason = $reason; hint = $hint; dryRun = $true
    }
    $Ledger.Add($row)
    $row
}
Export-ModuleMember -Function Request-ElanousUiaPlan
