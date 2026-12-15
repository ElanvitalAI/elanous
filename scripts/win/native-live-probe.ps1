# Run from a Windows checkout with dependencies installed.
# Isolates all state/config/profile paths to a GUID temp folder and prints only fixed
# one-line verdicts (`PASS|FAIL|SKIP <row> (<reason>)`) plus a final `SUMMARY` line.
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$driverPath = (Resolve-Path (Join-Path $PSScriptRoot 'native-live-probe.ts')).Path
$rows = @('caps', 'vault-dpapi', 'path-bridge', 'self-update', 'mingit', 'plugin', 'logon')
$pass = 0
$fail = 0
$skip = 0

New-Item -ItemType Directory -Path $root | Out-Null
try {
    $bunExe = (Get-Command bun.exe -CommandType Application | Select-Object -First 1).Source
    foreach ($row in $rows) {
        $phase = 'process setup'
        $child = $null
        try {
            $child = New-Object System.Diagnostics.Process
            $info = $child.StartInfo
            $info.FileName = $bunExe
            $info.Arguments = "`"$driverPath`" $row"
            $info.WorkingDirectory = $root
            $info.UseShellExecute = $false
            $info.RedirectStandardOutput = $true
            $info.RedirectStandardError = $true
            $info.EnvironmentVariables.Clear()
            foreach ($key in 'SystemRoot', 'ComSpec', 'ProgramFiles', 'ProgramFiles(x86)', 'PATHEXT', 'WINDIR') {
                $val = [Environment]::GetEnvironmentVariable($key)
                if ($null -ne $val -and $val -ne '') {
                    $info.EnvironmentVariables[$key] = $val
                }
            }
            $info.EnvironmentVariables['PATH'] = (Split-Path $bunExe) + ';' + $env:PATH
            foreach ($key in 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP',
                              'ELANOUS_STATE_DIR', 'ELANOUS_CONFIG_DIR', 'CODEX_HOME') {
                $info.EnvironmentVariables[$key] = $root
            }
            $info.EnvironmentVariables['ELANOUS_STATE_DIR_SOURCE'] = 'env'
            $info.EnvironmentVariables['NODE_ENV'] = 'test'
            $info.EnvironmentVariables['PROBE_REPO'] = $repo
            $info.EnvironmentVariables['PROBE_WORK_ROOT'] = $root
            $phase = 'driver start'
            if (-not $child.Start()) { throw 'Process did not start' }
            $phase = 'driver output'
            $stdout = $child.StandardOutput.ReadToEndAsync()
            $stderr = $child.StandardError.ReadToEndAsync()
            $child.WaitForExit()
            $code = $child.ExitCode
            $lines = @($stdout.Result -split "`r?`n" | Where-Object { $_ -ne '' })
            $result = if ($lines.Count -gt 0) { $lines[-1].Trim() } else { '' }
            $verdict = "FAIL $row (driver exit $code)"
            $phase = 'verdict regex'
            if ($code -eq 0 -and $result -cmatch "^(PASS|SKIP) $([regex]::Escape($row)) \(([A-Za-z0-9._:=,/+ -]{1,180})\)$") {
                $verdict = "$($Matches[1]) $row ($($Matches[2]))"
            } elseif ($code -eq 1 -and $result -cmatch "^FAIL $([regex]::Escape($row)) \(([A-Za-z0-9._:=,/+ -]{1,180})\)$") {
                $verdict = "FAIL $row ($($Matches[1]))"
            }
        } catch {
            # Never echo exception text: it can contain paths, environment values or child output.
            $cause = $_.Exception.GetBaseException()
            $kind = $cause.GetType().Name
            if ($phase -eq 'verdict regex' -and
                $cause.Message.Contains('[x-y]')) {
                $phase = 'reversed regex range'
            }
            $verdict = "FAIL $row (probe error: $kind - $phase)"
        } finally {
            if ($null -ne $child) { $child.Dispose() }
        }
        $verdict
        if ($verdict -clike 'PASS *') {
            $pass += 1
        } elseif ($verdict -clike 'SKIP *') {
            $skip += 1
        } else {
            $fail += 1
        }
    }
    "SUMMARY pass=$pass fail=$fail skip=$skip"
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
if ($fail -gt 0) { exit 1 }
