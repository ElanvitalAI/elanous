import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const line = (letter: string) => `--headless "C:\\Programs\\elanous.cmd" win job-run ${letter.repeat(32)} ${letter.repeat(64)}`;

describe.skipIf(!Bun.which('pwsh'))('schedule replacement', () => {
  function run(days: string[], time: string, failRegister = false, oldArguments = line('a')) {
    const dir = mkdtempSync(join(tmpdir(), 'elanous-schedule-'));
    dirs.push(dir);
    const state = join(dir, 'task.json');
    const original = { TaskPath: '\\Elanous\\Jobs\\', TaskName: 'existing', Actions: [{ Arguments: line('a') }], settings: 'original-settings', trigger: 'original-trigger' };
    writeFileSync(state, JSON.stringify(original));
    const script = join(dir, 'test.ps1');
    writeFileSync(script, `
function Get-ScheduledTask { param($TaskPath) Get-Content -Raw $env:TEST_STATE | ConvertFrom-Json }
function Unregister-ScheduledTask { param([Parameter(ValueFromPipeline)]$Task, $Confirm) process { Remove-Item $env:TEST_STATE } }
function New-ScheduledTaskAction { param($Execute, $Argument) @{ Execute = $Execute; Argument = $Argument } }
function New-ScheduledTaskTrigger { param([switch]$Weekly, [DayOfWeek[]]$DaysOfWeek, [datetime]$At) @{ Days = $DaysOfWeek; At = $At } }
function New-ScheduledTaskSettingsSet { param([switch]$AllowStartIfOnBatteries, [switch]$DontStopIfGoingOnBatteries) @{ battery = $true } }
function Get-ScheduledTaskInfo { param([Parameter(ValueFromPipeline)]$Task) process { @{ NextRunTime = [datetime]'2027-01-04T10:30:00' } } }
function Register-ScheduledTask {
  param($TaskName, $TaskPath, $Action, $Trigger, $Settings, $Description, [switch]$Force)
  if ($env:TEST_FAIL_REGISTER -eq 'yes') { throw 'registration failed' }
  if ((Test-Path $env:TEST_STATE) -and !$Force) { throw 'already exists' }
  @{ TaskName = $TaskName; TaskPath = $TaskPath; Actions = @(@{ Arguments = $Action.Argument }); trigger = $Trigger } | ConvertTo-Json -Depth 10 | Set-Content $env:TEST_STATE
}
& $env:TEST_SCRIPT
`);
    const proc = Bun.spawnSync(['pwsh', '-NoProfile', '-File', script], {
      env: { ...process.env, ELANOUS_WIN_ACTION: 'schedule.add', TEST_STATE: state, TEST_SCRIPT: resolve('scripts/win-actions/schedule.ps1'), TEST_FAIL_REGISTER: failRegister ? 'yes' : 'no' },
      stdin: Buffer.from(JSON.stringify({ name: 'existing', days, time, execute: script, arguments: line('b'), description: 'Elanous: look', replace: true, oldArguments })),
      stdout: 'pipe', stderr: 'pipe',
    });
    const result = JSON.parse(proc.stdout.toString());
    return { result, original, state: readFileSync(state, 'utf8') };
  }

  test.each([
    ['invalid day', ['Notaday'], '10:30', false, undefined, 'Notaday'],
    ['invalid time', ['Monday'], '25:99', false, undefined, 'DateTime'],
    ['registration failure', ['Monday'], '10:30', true, undefined, 'registration failed'],
    ['another job than the one in the question', ['Monday'], '10:30', false, line('c'), 'changed meanwhile'],
  ] as const)('%s keeps the existing task and settings', (_name, days, time, fail, old, why) => {
    const { result, original, state } = run([...days], time, fail, old);
    expect(result.ok).toBe(false);
    expect(result.error.message).toContain(why);
    expect(JSON.parse(state)).toEqual(original);
  });

  test('valid replacement registers the new task', () => {
    const { result, state } = run(['Monday'], '10:30');
    expect(result.ok).toBe(true);
    expect(result.result).toEqual({ name: 'existing', nextRun: '2027-01-04T10:30:00', oldArguments: line('a') });
    expect(JSON.parse(state)).toMatchObject({ TaskName: 'existing', Actions: [{ Arguments: line('b') }] });
  });
});
