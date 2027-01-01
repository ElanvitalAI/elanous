$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $policyPath = Join-Path $PSScriptRoot '../../graphs/win-actions/disk.policy.json'
    $policy = Get-Content -LiteralPath $policyPath -Raw | ConvertFrom-Json
    if ($policy.largeOldBytes -le 0 -or $policy.largeOldDays -le 0) { throw 'Invalid large old file policy' }
    $oldBefore = [DateTime]::UtcNow.AddDays(-[double]$policy.largeOldDays)
    # The parent action runner has a 60 second process timeout: src/win-actions/run.ts.
    $seconds = 30
    if ($null -ne $request.timeLimitSeconds) { $seconds = [double]$request.timeLimitSeconds }
    if ([double]::IsNaN($seconds) -or [double]::IsInfinity($seconds) -or $seconds -le 0 -or $seconds -gt 30) { throw 'timeLimitSeconds must be finite, greater than zero and at most 30' }
    $profile = [Environment]::GetFolderPath('UserProfile')
    if (-not $profile) { throw 'The user profile is unavailable' }
    $root = Get-Item -LiteralPath $profile -Force
    if (($root.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'The user profile is a link' }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $pending = [Collections.Generic.Stack[object]]::new()
    $pending.Push(@{ path = $root.FullName; parents = @() })
    $totals = @{}
    $files = [Collections.Generic.List[object]]::new()
    $unexamined = [Collections.Generic.List[object]]::new()
    $download = Join-Path $root.FullName 'Downloads'
    $separator = [IO.Path]::DirectorySeparatorChar
    $temp = [IO.Path]::GetTempPath().TrimEnd($separator)
    while ($pending.Count -gt 0) {
        $item = $pending.Pop()
        if ($clock.Elapsed.TotalSeconds -ge $seconds) {
            $unexamined.Add(@{ path = $item.path; reason = 'time limit' })
            continue
        }
        try { $children = @(Get-ChildItem -LiteralPath $item.path -Force -ErrorAction Stop) }
        catch { $unexamined.Add(@{ path = $item.path; reason = 'unreadable' }); continue }
        $totals[$item.path] = [long]0
        foreach ($child in $children) {
            if ($clock.Elapsed.TotalSeconds -ge $seconds) {
                $unexamined.Add(@{ path = $child.FullName; reason = 'time limit' })
                continue
            }
            $cloudOnly = -not $child.PSIsContainer -and ((([int]$child.Attributes -band 0x1000) -ne 0) -or (([int]$child.Attributes -band 0x400000) -ne 0))
            if ((($child.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) -and -not $cloudOnly) {
                $unexamined.Add(@{ path = $child.FullName; reason = 'link not followed' })
                continue
            }
            if ($child.PSIsContainer) {
                $pending.Push(@{ path = $child.FullName; parents = @($item.parents) + @($item.path) })
                continue
            }
            # Offline or recall-on-data-access files are not hydrated during a scan.
            $size = if ($cloudOnly) { [long]0 } else { [long]$child.Length }
            $totals[$item.path] += $size
            foreach ($parent in $item.parents) { $totals[$parent] += $size }
            $path = $child.FullName
            $isTemp = $path.StartsWith($temp + $separator, [StringComparison]::OrdinalIgnoreCase) -or $child.Extension -ieq '.tmp'
            $isDownload = $path.StartsWith($download + $separator, [StringComparison]::OrdinalIgnoreCase)
            $isLargeOld = $size -ge [long]$policy.largeOldBytes -and $child.LastWriteTimeUtc -le $oldBefore
            $files.Add(@{ path = $path; bytes = $size; modified = $child.LastWriteTimeUtc.ToString('o'); temporary = $isTemp; download = $isDownload; cloudOnly = $cloudOnly; largeOld = $isLargeOld; duplicate = $null })
        }
    }
    # Like src/win-actions/files-tidy.ts, only equal size and SHA-256 identify duplicates.
    $groups = @($files.ToArray() | Where-Object { -not $_.cloudOnly } | Group-Object -Property bytes)
    foreach ($group in $groups) {
        if ($group.Count -lt 2) { continue }
        $hashes = @{}
        foreach ($file in $group.Group) {
            if ($clock.Elapsed.TotalSeconds -ge $seconds) {
                $unexamined.Add(@{ path = $file.path; reason = 'duplicate check time limit' })
                continue
            }
            $stream = $null
            $sha = $null
            try {
                $before = Get-Item -LiteralPath $file.path -Force -ErrorAction Stop
                if (($before.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or $before.Length -ne $file.bytes -or $before.LastWriteTimeUtc.ToString('o') -ne $file.modified) { throw 'File changed before duplicate check' }
                $stream = [IO.File]::Open($file.path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
                $sha = [Security.Cryptography.SHA256]::Create()
                $buffer = [byte[]]::new(65536)
                while (($count = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                    if ($clock.Elapsed.TotalSeconds -ge $seconds) { throw 'Duplicate check time limit' }
                    [void]$sha.TransformBlock($buffer, 0, $count, $buffer, 0)
                }
                [void]$sha.TransformFinalBlock($buffer, 0, 0)
                $after = Get-Item -LiteralPath $file.path -Force -ErrorAction Stop
                if ($after.Length -ne $file.bytes -or $after.LastWriteTimeUtc.ToString('o') -ne $file.modified) { throw 'File changed during duplicate check' }
                $hash = [BitConverter]::ToString($sha.Hash)
                if (-not $hashes.ContainsKey($hash)) { $hashes[$hash] = [Collections.Generic.List[object]]::new() }
                $hashes[$hash].Add($file)
            } catch {
                $reason = if ($clock.Elapsed.TotalSeconds -ge $seconds) { 'duplicate check time limit' } else { 'duplicate check unavailable' }
                $unexamined.Add(@{ path = $file.path; reason = $reason })
            } finally {
                if ($null -ne $stream) { $stream.Dispose() }
                if ($null -ne $sha) { $sha.Dispose() }
            }
        }
        foreach ($matches in $hashes.Values) {
            if ($matches.Count -gt 1) { foreach ($file in $matches) { $file.duplicate = $true } }
        }
    }
    $folders = @($totals.GetEnumerator() | ForEach-Object { @{ path = $_.Key; bytes = $_.Value; complete = ($unexamined.Count -eq 0) } } | Sort-Object -Property bytes -Descending)
    $result = @{ folders = $folders; files = @($files.ToArray() | Sort-Object -Property bytes -Descending); notLookedAt = $unexamined.ToArray(); complete = ($unexamined.Count -eq 0) }
    @{ ok = $true; result = $result } | ConvertTo-Json -Depth 10 -Compress
} catch {
    @{ ok = $false; error = @{ code = 'disk_look_failed'; message = $_.Exception.Message } } | ConvertTo-Json -Depth 5 -Compress
}
