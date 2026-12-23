import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deployBody, sshPsArgv, sshTransport, type SshExecBoundary } from './win-scenario-ssh.js';
import * as facade from './win-scenario-runner.js';

const originalPath = process.env.PATH;
let tmp = '';
afterEach(() => {
  process.env.PATH = originalPath;
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = '';
});

test('runner facade preserves the SSH helper exports', () => {
  expect(facade.sshPsArgv).toBe(sshPsArgv);
  expect(facade.deployBody).toBe(deployBody);
  const argv = sshPsArgv('windows.example', 'Write-Output "한글"');
  const encoded = argv[argv.indexOf('-EncodedCommand') + 1];
  expect(Buffer.from(encoded!, 'base64').toString('utf16le')).toBe('$ProgressPreference=\'SilentlyContinue\';$ErrorActionPreference=\'Stop\';Write-Output "한글"');
});

test('SSH transport deploy stages the scenario through ssh and scp', async () => {
  tmp = mkdtempSync(join(tmpdir(), 'scenario-ssh-test-'));
  const log = join(tmp, 'commands');
  for (const cmd of ['ssh', 'scp']) {
    writeFileSync(join(tmp, cmd), `#!/bin/sh\nprintf '%s\\n' '${cmd}' >> '${log}'\nexit 0\n`, { mode: 0o755 });
  }
  process.env.PATH = `${tmp}:${originalPath}`;
  const config = { python: 'python3', poll_ms: 10, evidence_labels: [], cli: 'elanous' };
  const transport = sshTransport('windows.example', tmp, config);
  await transport.deploy([{ id: 'launch', action: 'launch', target: 'app', timeout_sec: 10, irreversible: false }], {
    installer: 'C:\\stage\\setup.exe',
    install: { args: ['/S'], dir: 'C:\\App', exe: 'app.exe', uninstall_display_re: 'App' },
  });
  const commands = readFileSync(log, 'utf8').trim().split('\n');
  expect(commands).toEqual(['ssh', 'scp']);
  const staged = JSON.parse(readFileSync(join(tmp, 'scenario.json'), 'utf8'));
  expect(staged.steps).toEqual([{ id: 'launch', action: 'launch', target: 'app', timeout_sec: 10, irreversible: false }]);
  expect(staged.installer).toBe('C:\\stage\\setup.exe');
  expect(staged.install.exe).toBe('app.exe');
});

// The two real scripts run in PowerShell 7; only the Task Scheduler commands and the Windows account are stand-ins.
const pwsh = Bun.which('pwsh');
const STANDINS = `
function New-ScheduledTaskPrincipal { }
function New-ScheduledTaskAction { }
function New-ScheduledTaskSettingsSet { }
function Say($what) { Add-Content -LiteralPath $env:TASK_LOG -Value $what }
function Register-ScheduledTask { Say 'register' }
function Start-ScheduledTask { Say 'start' }
function Stop-ScheduledTask { [CmdletBinding()] param($TaskName) Say 'stop' }
function Unregister-ScheduledTask { [CmdletBinding(SupportsShouldProcess)] param($TaskName) Say 'unregister' }
function Get-ScheduledTask { [CmdletBinding()] param($TaskName)
  if ($env:TASK -eq 'missing') { Write-Error 'no such task' -Category ObjectNotFound; return }
  if ($env:TASK -eq 'denied') { Write-Error 'access denied' -Category PermissionDenied; return }
  $stopped = (Test-Path $env:TASK_LOG) -and ((Get-Content $env:TASK_LOG) -contains 'stop')
  [pscustomobject]@{ State = $(if ($env:TASK -eq 'stops' -and $stopped) { 'Ready' } else { 'Running' }) }
}
`;
/** What the transport would send for run() and stop(), pointed at a local folder. */
async function scripts(): Promise<{ play: (which: 'run' | 'stop', task: string) => { rc: number | null; log: string[] } }> {
  tmp = mkdtempSync(join(tmpdir(), 'scenario-fence-'));
  const remote = join(tmp, 'remote'), log = join(tmp, 'tasks');
  mkdirSync(remote);
  writeFileSync(join(remote, 'launch.step.json'), '{"id":"launch","result":"pass"}');
  const sent: string[] = [];
  const read = (args: readonly string[]) => { sent.push(Buffer.from(args.at(-1)!, 'base64').toString('utf16le')); };
  const exec = {
    spawn(_cmd: string, args: readonly string[]) {
      read(args);
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), exitCode: 0, signalCode: null, kill: () => true });
      queueMicrotask(() => { child.stdout.end(); child.emit('close', 0); });
      return child;
    },
    spawnSync(cmd: string, args: readonly string[]) { if (cmd === 'ssh') read(args); return { status: 0 }; },
  } as unknown as SshExecBoundary;
  const transport = sshTransport('windows.example', tmp, { python: 'python3', poll_ms: 10, evidence_labels: [], cli: 'elanous' }, exec);
  await transport.deploy([{ id: 'launch', action: 'launch', target: 'app', timeout_sec: 10, irreversible: false }], {
    installer: 'x', install: { args: [], dir: 'x', exe: 'x', uninstall_display_re: 'x' } });
  for await (const _ of transport.run()) { /* only the script is wanted */ }
  await transport.stop!();
  const [, run, stop] = sent;
  const folder = /'([^']*)\/task\.fence'/.exec(run!)![1]!;
  const local = (body: string) => STANDINS + body.replaceAll(folder, remote).replace('[Security.Principal.WindowsIdentity]::GetCurrent().Name', "'person'");
  writeFileSync(join(tmp, 'run.ps1'), local(run!)); writeFileSync(join(tmp, 'stop.ps1'), local(stop!));
  return { play(which, task) {
    rmSync(log, { force: true });
    const r = spawnSync(pwsh!, ['-NoProfile', '-NonInteractive', '-File', join(tmp, which + '.ps1')], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, TASK: task, TASK_LOG: log } });
    return { rc: r.status, log: existsSync(log) ? readFileSync(log, 'utf8').trim().split(/\r?\n/) : [] };
  } };
}

test.skipIf(!pwsh)('a start that arrives after the stop never registers or starts the task', async () => {
  const { play } = await scripts();
  expect(play('run', 'missing')).toMatchObject({ rc: 0, log: ['register', 'start', 'stop', 'unregister'] });
  expect(play('stop', 'missing')).toEqual({ rc: 0, log: [] });
  const late = play('run', 'missing');
  expect(late.rc).not.toBe(0);
  expect(late.log).not.toContain('register');
  expect(late.log).not.toContain('start');
}, 180_000);

test.skipIf(!pwsh)('only a task that is gone or no longer runs counts as stopped', async () => {
  const { play } = await scripts();
  expect(play('stop', 'stops')).toEqual({ rc: 0, log: ['stop', 'unregister'] });
  expect(play('stop', 'keeps-running').rc).not.toBe(0);
  expect(play('stop', 'denied').rc).not.toBe(0);
}, 180_000);
