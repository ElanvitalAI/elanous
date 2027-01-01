# Windows PowerShell 5.1 and PowerShell 7 both answer here: no pipeline chain operators and no newer syntax.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

function Get-ElanousJobs {
    @(Get-ScheduledTask -TaskPath $folder -ErrorAction SilentlyContinue | Where-Object { $_.TaskPath -ceq $folder })
}
function Write-Answer($value) {
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $value -Depth 8 -Compress))
}

try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    if ($request -isnot [System.Management.Automation.PSCustomObject]) { throw 'Expected a JSON object.' }
    $folder = '\Elanous\Jobs\'
    $action = $env:ELANOUS_WIN_ACTION
    $names = @($request.PSObject.Properties | ForEach-Object { $_.Name })
    if ($action -ceq 'schedule.add') {
        $expected = @('name', 'days', 'time', 'execute', 'arguments', 'description', 'replace', 'oldArguments')
        $missing = @($expected | Where-Object { $_ -cnotin $names })
        $other = @($names | Where-Object { $_ -cnotin $expected })
        if ($missing.Count -gt 0 -or $other.Count -gt 0) { throw 'Expected name, days, time, execute, arguments, description, replace and oldArguments.' }
        if ($request.replace -isnot [bool]) { throw 'replace must be true or false.' }
        $arguments = [string]$request.arguments
        if ($arguments -cnotmatch '^--headless "[^"]+" win job-run [a-f0-9]{32} [a-f0-9]{64}$') { throw 'Expected the number of an Elanous job.' }
        if (-not (Test-Path -LiteralPath ([string]$request.execute) -PathType Leaf)) { throw 'The Windows console host was not found.' }
        # Everything is built before the scheduler is touched: a wrong day or time leaves the old job as it was.
        $at = [datetime]::ParseExact([string]$request.time, 'HH:mm', [System.Globalization.CultureInfo]::InvariantCulture)
        $trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek ([System.DayOfWeek[]]@($request.days)) -At $at
        $taskAction = New-ScheduledTaskAction -Execute ([string]$request.execute) -Argument $arguments
        # Without these two a laptop on battery would skip the job without a word.
        $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        # Task Scheduler does not tell upper and lower case apart in a name.
        $old = @(Get-ElanousJobs | Where-Object { $_.TaskName -ieq $request.name })
        if ($old.Count -gt 0 -and -not $request.replace) { throw ('A job named "{0}" already exists.' -f $old[0].TaskName) }
        $oldArguments = $null
        if ($old.Count -gt 0) {
            $oldArguments = [string]$old[0].Actions[0].Arguments
            # Only the job that the question named may go.
            if ($oldArguments -cne [string]$request.oldArguments) { throw 'The job to replace has changed meanwhile. Nothing was changed.' }
        }
        # -Force writes the new job over the old one in a single step. When it is refused, the old job is still there.
        $parameters = @{ TaskName = [string]$request.name; TaskPath = $folder; Action = $taskAction; Trigger = $trigger; Settings = $settings; Description = [string]$request.description }
        if ($old.Count -gt 0) { $parameters.Force = $true }
        Register-ScheduledTask @parameters | Out-Null
        $now = @(Get-ElanousJobs | Where-Object { $_.TaskName -ieq $request.name })
        if ($now.Count -ne 1 -or [string]$now[0].Actions[0].Arguments -cne $arguments) { throw 'The scheduler did not keep the job.' }
        $next = $null
        try { $next = ($now[0] | Get-ScheduledTaskInfo).NextRunTime.ToString('yyyy-MM-ddTHH:mm:ss') } catch { $next = $null }
        Write-Answer @{ ok = $true; result = @{ name = $now[0].TaskName; nextRun = $next; oldArguments = $oldArguments } }
        exit
    }
    if ($action -ceq 'schedule.remove') {
        if ($names.Count -ne 1 -or $request.name -isnot [string] -or [string]::IsNullOrWhiteSpace($request.name)) { throw 'Expected an exact job name.' }
        $matchedTasks = @(Get-ElanousJobs | Where-Object { $_.TaskName -ceq $request.name })
        if ($matchedTasks.Count -ne 1) { throw 'Job not found.' }
        $oldArguments = [string]$matchedTasks[0].Actions[0].Arguments
        $matchedTasks[0] | Unregister-ScheduledTask -Confirm:$false
        Write-Answer @{ ok = $true; result = @{ name = $request.name; removed = $true; oldArguments = $oldArguments } }
        exit
    }
    if ($action -cne 'schedule.list' -or $names.Count -ne 0) { throw 'Expected an empty JSON object for schedule.list.' }
    $jobs = @(Get-ElanousJobs | ForEach-Object {
        $info = $_ | Get-ScheduledTaskInfo
        $code = ([long]$info.LastTaskResult -band 0xffffffffL)
        $never = $code -eq 0x41303
        $result = if ($never) { 'not run yet' } elseif ($code -eq 0x41301) { 'running' } elseif ($code -eq 0) { 'success' } else { ('0x{0:X8}' -f $code) }
        # Written out here: 5.1 and 7 put a date into JSON in two different ways.
        $next = if ($info.NextRunTime) { $info.NextRunTime.ToString('yyyy-MM-ddTHH:mm:ss') } else { $null }
        $last = if ($never -or -not $info.LastRunTime) { $null } else { $info.LastRunTime.ToString('yyyy-MM-ddTHH:mm:ss') }
        [ordered]@{ name = $_.TaskName; arguments = [string]$_.Actions[0].Arguments; nextRun = $next; lastRun = $last; lastResult = $result }
    })
    Write-Answer @{ ok = $true; result = $jobs }
} catch {
    $code = if ($env:ELANOUS_WIN_ACTION -ceq 'schedule.remove') { 'schedule_remove_failed' } elseif ($env:ELANOUS_WIN_ACTION -ceq 'schedule.add') { 'schedule_add_failed' } else { 'schedule_list_failed' }
    Write-Answer @{ ok = $false; error = @{ code = $code; message = $_.Exception.Message } }
}
