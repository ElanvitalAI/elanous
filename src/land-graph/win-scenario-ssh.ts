// SSH deployment and interactive Windows scenario execution.
import {
  spawn, spawnSync, type ChildProcessByStdio, type SpawnOptionsWithStdioTuple, type SpawnSyncOptions, type SpawnSyncReturns, type StdioNull, type StdioPipe,
} from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { ps51Argv } from '../kit/win-ps/ps51.js';
import { leaseSshArgs } from '../kit/win-ps/lease-ssh.js';
import { runnerPolicy } from './win-receipt-runner.js';
import type { ScenarioTransport } from './win-scenario-types.js';

type TransportConfig = { python: string; poll_ms: number; evidence_labels: string[]; cli: string };

/** The ssh argv of one Windows PowerShell 5.1 call (lease alias -F when the host has one · BatchMode · Stop on error) — exported for
 *  the transport's own tests. */
export const sshPsArgv = (host: string, body: string): string[] =>
  [...leaseSshArgs(host), '-o', 'BatchMode=yes', host, ...ps51Argv("$ErrorActionPreference='Stop';" + body)];
/** Deploy step: refuse a non-Windows host (5.1 has no $IsWindows), then a private folder for the run. */
export const deployBody = (remote: string): string => `if ($env:OS -ne 'Windows_NT') { exit 1 }
        New-Item -Type Directory -Path '${remote}' | Out-Null
        $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        icacls.exe '${remote}' /inheritance:r /grant:r ("*" + $sid + ":(OI)(CI)F") | Out-Null
        if ($LASTEXITCODE -ne 0) { exit 1 }`;

/** Test seam for the two ways a process is started here. */
export type SshExecBoundary = {
  spawn?: (cmd: string, args: readonly string[], options: SpawnOptionsWithStdioTuple<StdioNull, StdioPipe, StdioNull>) => ChildProcessByStdio<null, Readable, null>;
  spawnSync?: (cmd: string, args: readonly string[], options: SpawnSyncOptions) => SpawnSyncReturns<string | Buffer>;
};

export function sshTransport(host: string, dir: string, cfg: TransportConfig, exec?: SshExecBoundary): ScenarioTransport {
  const spawnImpl: NonNullable<SshExecBoundary['spawn']> = exec?.spawn ?? spawn;
  const spawnSyncImpl: NonNullable<SshExecBoundary['spawnSync']> = exec?.spawnSync ?? spawnSync;
  const p = runnerPolicy();
  const id = randomUUID();
  const remote = p.remote_root + '/' + id;
  const options = [...leaseSshArgs(host), '-o', 'BatchMode=yes'];
  const timeout = p.timeout_sec * 1000;
  // WIN-SCENARIO-RUNNER-PS51 (12-17 06:05 run1 install FAIL «pwsh» not found): Windows PowerShell 5.1 ships with every Windows —
  // pwsh 7 does not (mbpo VM · Azure blank · elangram's ssh PATH has neither). One launcher for every Windows ssh call (kit/win-ps).
  const command = (body: string) => sshPsArgv(host, body);
  function call(cmd: string, args: string[]) {
    const r = spawnSyncImpl(cmd, args, { timeout, stdio: 'ignore' });
    if (r.error || r.status !== 0) throw r.error ?? Error(cmd);
  }
  let outputs: string[] = [];
  let activeChild: { child: ReturnType<NonNullable<SshExecBoundary['spawn']>>; closed: Promise<boolean> } | undefined;
  async function terminateChild(entry: typeof activeChild): Promise<boolean> {
    if (!entry) return true;
    const { child, closed } = entry;
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      const settled = await Promise.race([
        closed.then(() => true),
        // Give ssh half a second to end by itself before it is killed.
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 500)),
      ]);
      if (!settled && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        return Promise.race([
          closed.then(() => true),
          // A killed ssh that has not closed by now counts as not confirmed; waiting longer would hold the caller.
          new Promise<boolean>(resolve => setTimeout(() => resolve(false), 500)),
        ]);
      }
      return settled;
    }
    await closed;
    return true;
  }
  return {
    async probe() { call('ssh', command("if ($env:OS -ne 'Windows_NT') { exit 1 }; exit 0")); },
    async deploy(steps, settings) {
      outputs = steps.map(step => remote + '/' + step.id + '.step.json');
      const file = join(dir, 'scenario.json');
      writeFileSync(file, JSON.stringify({ steps, evidence_labels: cfg.evidence_labels, cli: cfg.cli, ...settings, poll_ms: cfg.poll_ms }),
        { mode: 0o600 });
      call('ssh', command(deployBody(remote)));
      call('scp', [...options, resolve(import.meta.dir, '../../scripts/win-scenario/uia_runner.py'), file, host + ':' + remote + '/']);
    },
    async *run() {
      // OpenSSH runs outside the interactive desktop. Use only the already logged-in
      // account's interactive token, with no password, elevation or UAC changes.
      const body = `
        $name = 'uia-${id}'
        $fence = '${remote}/task.fence'
        $stopped = '${remote}/task.stopped'
        $who = [Security.Principal.WindowsIdentity]::GetCurrent().Name
        $principal = New-ScheduledTaskPrincipal -UserId $who -LogonType Interactive -RunLevel Limited
        $action = New-ScheduledTaskAction -Execute '${cfg.python}' -Argument '-I -u ${remote}/uia_runner.py' -WorkingDirectory '${remote}'
        $limit = New-TimeSpan -Seconds ${p.timeout_sec}
        $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit $limit -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        $lockStream = $null
        for ($i = 0; $i -lt 50; $i++) {
          try {
            $lockStream = [System.IO.File]::Open($fence, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
            break
          } catch [System.IO.IOException] {
            # wait for the stop that holds the fence
            Start-Sleep -Milliseconds 100
          }
        }
        if ($null -eq $lockStream) { exit 1 }
        $started = $false
        try {
          if (Test-Path -LiteralPath $stopped) { exit 1 }
          Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings | Out-Null
          Start-ScheduledTask -TaskName $name
          $started = $true
        } finally {
          if (-not $started) {
            Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
            Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
          }
          $lockStream.Dispose()
        }
        try {
          $end = [DateTime]::UtcNow + $limit
          foreach ($file in @('${outputs.join("','")}')) {
            while (!(Test-Path -LiteralPath $file)) {
              if ([DateTime]::UtcNow -ge $end) { exit 1 }
              Start-Sleep -Milliseconds ${cfg.poll_ms}
            }
            $line = Get-Content -LiteralPath $file -Raw -Encoding utf8
            $line
            if (($line | ConvertFrom-Json).result -notin @('pass','skip')) { break }
          }
        } finally { Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue }`;
      const child = spawnImpl('ssh', command(body), { timeout, stdio: ['ignore', 'pipe', 'ignore'] });
      const closed = new Promise<boolean>(done => {
        child.once('error', () => done(false));
        child.once('close', code => done(code === 0));
      });
      activeChild = { child, closed };
      try {
        for await (const line of createInterface({ input: child.stdout })) yield line;
        if (!await closed) throw Error('ssh');
      } finally {
        // An ssh that did not end stays here, so stop() sees it.
        if (await terminateChild(activeChild) && activeChild?.child === child) activeChild = undefined;
      }
    },
    async stop() {
      if (!await terminateChild(activeChild)) return false;
      activeChild = undefined;
      const body = `
        $name = 'uia-${id}'
        $fence = '${remote}/task.fence'
        $stopped = '${remote}/task.stopped'
        $lockStream = $null
        if (Test-Path -LiteralPath '${remote}') {
          for ($i = 0; $i -lt 50; $i++) {
            try {
              $lockStream = [System.IO.File]::Open($fence, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
              break
            } catch [System.IO.IOException] {
              # wait for the start that holds the fence
              Start-Sleep -Milliseconds 100
            }
          }
          if ($null -eq $lockStream) { exit 1 }
        }
        try {
          if (Test-Path -LiteralPath '${remote}') {
            Set-Content -LiteralPath $stopped -Value 'stopped' -Encoding ascii
          }
          $err = $null
          $task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue -ErrorVariable err
          foreach ($e in @($err)) {
            if ($null -ne $e -and $e.CategoryInfo.Category -ne [System.Management.Automation.ErrorCategory]::ObjectNotFound) { exit 1 }
          }
          if ($task) {
            $stopErr = $null
            Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue -ErrorVariable stopErr
            foreach ($e in @($stopErr)) {
              if ($null -ne $e -and $e.CategoryInfo.Category -ne [System.Management.Automation.ErrorCategory]::ObjectNotFound) { exit 1 }
            }
            $err2 = $null
            $task2 = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue -ErrorVariable err2
            foreach ($e in @($err2)) {
              if ($null -ne $e -and $e.CategoryInfo.Category -ne [System.Management.Automation.ErrorCategory]::ObjectNotFound) { exit 1 }
            }
            if ($task2 -and $task2.State -notin @('Ready', 'Disabled')) { exit 1 }
            $unregErr = $null
            Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue -ErrorVariable unregErr
            foreach ($e in @($unregErr)) {
              if ($null -ne $e -and $e.CategoryInfo.Category -ne [System.Management.Automation.ErrorCategory]::ObjectNotFound) { exit 1 }
            }
          }
          exit 0
        } finally {
          if ($null -ne $lockStream) { $lockStream.Dispose() }
        }`;
      try {
        call('ssh', command(body));
        return true;
      } catch {
        return false;
      }
    },
    async fetch(files) {
      if (files[0].startsWith('frames/')) {
        // One SFTP glob avoids opening an SSH connection for each numbered frame.
        call('scp', [...options, host + ':' + remote + '/frames/[0-9][0-9][0-9][0-9][0-9].png', join(dir, 'frames')]);
      } else {
        call('scp', [...options, ...files.map(file => host + ':' + remote + '/' + file), dir]);
      }
    },
  };
}
