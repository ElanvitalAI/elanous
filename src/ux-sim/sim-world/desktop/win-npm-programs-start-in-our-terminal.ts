// «codex» typed in a new tile on a fresh Windows PC: npm put it there as a script, and Windows PowerShell 5.1 refuses every script.
// Our own tile opens with the rule of PowerShell 7, for that tile only. That PowerShell really obeys the line, and that a company's
// policy stands above it, was measured on Windows 11 (numbers in the PR); here stands which shell gets the line and what it says.
import assert from 'node:assert/strict';
import { webtermShellArgs, windowsTerminalShell } from '../../../platform/default-shell.js';
import type { SimWorldScenario } from '../types.js';

const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', pwsh = 'C:\\PS7\\pwsh.exe', bash = 'C:\\Git\\bin\\bash.exe';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-NPM-PROGRAMS-START-IN-OUR-TERMINAL',
  title: 'codex, claude and npm start when they are typed in a new tile on a fresh Windows PC',
  async run(ctx) {
    const tile = windowsTerminalShell({ platform: 'win32', env: { SystemRoot: 'C:\\Windows', LANG: 'ko' }, existsSync: path => path === ps });
    assert.equal(tile?.path, ps);
    const start = tile.args.at(-1)!;
    assert.match(start, /\$env:PSExecutionPolicyPreference = 'RemoteSigned'/, 'the tile must let a program of npm run');
    assert.match(start, /Git Bash 없음/, 'the words about Git Bash stay');
    // Only where nobody chose: the person's own choice for the user or the PC, or one this process was given, is asked about first.
    for (const asked of ['-not $env:PSExecutionPolicyPreference', 'HKEY_CURRENT_USER', 'HKEY_LOCAL_MACHINE']) assert.ok(start.indexOf(asked) >= 0 && start.indexOf(asked) < start.indexOf('RemoteSigned'), asked);
    // For this tile only, and never with the rules that let everything run.
    for (const never of ['Set-ExecutionPolicy', 'Bypass', 'Unrestricted', 'SetValue', 'Set-ItemProperty']) assert.ok(!start.includes(never), never);
    assert.ok(!start.includes('"'), 'Windows PowerShell 5.1 loses double quotes in an argument');
    for (const other of [pwsh, bash]) assert.ok(!webtermShellArgs(other, 'win32').join(' ').includes('ExecutionPolicy'), other);
    ctx.recorder.event('terminal.programs-start', { shell: tile.path });
    return { ok: true };
  },
}];
