// Exercise the shipped Bash entry and shell approval gate; only the OS process is simulated.
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { dispatchBash } from '../../../skills/tools/index.js';
import { _getShellApproverForTesting, setShellApprover } from '../../../shell-primitive/runtime.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'POWERSHELL-DANGER-ASKS';
const encode = (s: string) => Buffer.from(s, 'utf16le').toString('base64');
const danger = [
  'Remove-Item tree -Recurse', 'RI tree -r', 'rmdir tree -ReC', 'cmd /c "del /s tree"',
  'Format-Volume -DriveLetter X', 'Clear-Disk 1', 'Set-MpPreference -DisableRealtimeMonitoring $true',
  'Set-ExecutionPolicy Bypass -Scope LocalMachine', 'powershell -EncodedCommand !!!',
  `powershell -EncodedCommand ${encode('Remove-Item tree -ReC')}`,
];
const reading = [
  'Get-ChildItem -Recurse', 'reg query HKCU', 'Get-Disk', 'Get-Volume', 'Get-MpPreference',
  'Get-ExecutionPolicy', 'Set-ExecutionPolicy Bypass -Scope Process',
  `powershell -EncodedCommand ${encode('Get-ChildItem -Recurse')}`,
  'echo "Remove-Item tree -Recurse"', 'echo "reg delete HKCU"',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Windows destructive commands ask before starting, while reading runs',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const previous = _getShellApproverForTesting();
    const fail = (message: string) => simWorldFailure(message, id);
    let starts = 0, questions = 0;
    let answer: 'allow-once' | 'deny-once' = 'deny-once';
    let beforeQuestion = 0;
    setShellApprover(async () => { questions++; beforeQuestion = starts; return answer; });
    const spawn = (() => {
      starts++;
      const child = new EventEmitter() as ChildProcess;
      Object.assign(child, { stdout: new EventEmitter(), stderr: new EventEmitter(), pid: undefined, kill: () => true });
      setTimeout(() => child.emit('close', 0), 0);
      return child;
    }) as NonNullable<import('../../../platform/process-tree.js').ProcessTreeDeps['spawn']>;
    const run = (command: string) => dispatchBash({ command }, { cwd: ctx.universeRoot, processDeps: { spawn } });
    try {
      // Each event passes through dispatchBash and its real gate. Seed rotates order.
      const rows = [...danger.map(command => ({ command, dangerous: true })), ...reading.map(command => ({ command, dangerous: false }))];
      const offset = ctx.seed % rows.length;
      const ordered = [...rows.slice(offset), ...rows.slice(0, offset)];
      for (const row of ordered) {
        const q = questions, s = starts;
        const result = await run(row.command);
        const observed = { questions: questions - q, starts: starts - s, output: result.output };
        if (row.dangerous && (questions !== q + 1 || starts !== s || beforeQuestion !== s))
          return fail(`${row.command}: expected one question before any start and denial; observed ${JSON.stringify(observed)}`);
        if (!row.dangerous && (questions !== q || starts !== s + 1 || result.exitCode !== 0))
          return fail(`${row.command}: expected no question and one successful start; observed ${JSON.stringify(observed)}`);
      }
      // A yes must still allow the same dangerous operation to start.
      answer = 'allow-once';
      const q = questions, s = starts;
      const yes = await run('reg delete HKCU\\Software\\Example');
      if (questions !== q + 1 || beforeQuestion !== s || starts !== s + 1 || yes.exitCode !== 0)
        return fail(`reg delete after yes: expected question before one start; observed questions=${questions - q}, starts=${starts - s}, exit=${yes.exitCode}`);
      ctx.recorder.event('desktop.powershell-danger-asks', { commands: rows.length, dangerous: danger.length, reading: reading.length, yesStarted: true });
      return { ok: true };
    } finally { setShellApprover(previous); }
  },
}];
