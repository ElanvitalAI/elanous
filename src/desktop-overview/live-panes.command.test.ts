import { expect, test } from 'bun:test';
import { commandRunningFor, posixShellWork, windowsShellWork } from './live-panes.js';

test('a shell whose terminal another process group holds has a command running; one with a job in the background is not known', () => {
  // pid · parent · its group · the group in front of the terminal (-1 = no terminal) · state
  const work = posixShellWork('  100 1 100 207 Ss\n  207 100 207 207 S+\n  101 1 101 101 Ss+\n  102 1 102 -1 Ss\n  103 1 103 103 Ss+\n  300 103 300 103 S\n  104 1 104 104 Ss+\n  301 104 301 104 Z\n\n', [100, 101, 102, 103, 104]);
  expect([100, 101, 102, 103, 104].map((pid) => commandRunningFor(work, pid))).toEqual([true, false, false, undefined, false]);
  expect([commandRunningFor(work, 0), commandRunningFor(null, 100)]).toEqual([undefined, undefined]);
});

test('Windows: a program the shell started counts, its console host does not; without one nobody can tell', () => {
  const rows = [
    { pid: 10, parent: 1, name: 'powershell.exe' }, { pid: 11, parent: 10, name: 'conhost.exe' }, { pid: 12, parent: 10, name: 'PING.EXE' },
    { pid: 20, parent: 1, name: 'powershell.exe' }, { pid: 21, parent: 20, name: 'OpenConsole.exe' }, { pid: 30, parent: 12, name: 'other.exe' },
  ];
  expect([10, 20].map((pid) => commandRunningFor(windowsShellWork(rows, [10, 20]), pid))).toEqual([true, undefined]);
});

test.skipIf(process.platform === 'win32')('a real shell: waiting at its prompt, with a job in the background', async () => {
  const { spawn } = await import('node:child_process');
  const { execFileSync } = await import('node:child_process');
  const look = (pid: number) => commandRunningFor(posixShellWork(execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,tpgid=,stat='], { encoding: 'utf8' }), [pid]), pid);
  const shell = spawn('/bin/sh', [], { stdio: ['pipe', 'pipe', 'ignore'], detached: true });
  const says = () => new Promise<void>((resolve) => shell.stdout.once('data', () => resolve()));
  try {
    let ready = says(); shell.stdin.write('echo here\n'); await ready;
    expect(look(shell.pid!)).toBe(false);
    ready = says(); shell.stdin.write('sleep 30 & echo started\n'); await ready;
    expect(look(shell.pid!)).toBeUndefined();
  } finally { process.kill(-shell.pid!, 'SIGKILL'); }
});
