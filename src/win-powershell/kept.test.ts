// POWERSHELL-SESSION-STAYS — with a real PowerShell. TEST_PWSH names one; without any these are left out.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askInWords } from '../acp/ask-in-words.js';
import { isLookOnlyCall } from '../acp/look-only-command.js';
import { overwrites } from '../acp/overwrites.js';
import { withAgreedDelete } from '../shell-primitive/folder-delete.js';
import { POWERSHELL_NOBODY_ASKED, dispatchPowerShell, type PowerShellOptions, type PowerShellResult } from '../skills/tools/powershell.js';
import { choosePowerShell } from './edition.js';
import { endKept, keptFolder } from './kept.js';

const pwsh = process.env.TEST_PWSH ?? (process.platform === 'win32' ? choosePowerShell('', undefined).file : Bun.which('pwsh'));
const real = test.skipIf(!pwsh || !existsSync(pwsh));
let dir = '';
beforeAll(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'ps-kept-'))); mkdirSync(join(dir, '안')); });
afterAll(() => { for (const chat of ['a', 'b']) endKept(chat); rmSync(dir, { recursive: true, force: true }); });

const pids: number[] = [];
const machine: PowerShellOptions['machine'] = { choose: () => ({ file: pwsh!, version: 'test', error: undefined }), spawn: (file, args, options) => { const child = spawn(file, args, options); pids.push(child.pid!); return child; } };
const run = (command: string, chat: string | null = 'a', more: Partial<PowerShellOptions> = {}, args: object = { keep: true }): Promise<PowerShellResult> =>
  withAgreedDelete(command, () => dispatchPowerShell({ command, ...args }, { cwd: dir, machine, ...(chat ? { sessionId: chat } : {}), ...more }));
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const gone = async (pid: number): Promise<boolean> => { for (let i = 0; i < 100 && alive(pid); i++) await Bun.sleep(50); return !alive(pid); };

test('in a kept session every script asks, also one that only looks', async () => {
  expect(isLookOnlyCall('PowerShell', { command: 'ls' })).toBe(true);
  expect(isLookOnlyCall('PowerShell', { command: 'ls', keep: true })).toBe(false);
  expect(overwrites('PowerShell', { command: 'ls', keep: true }, dir)).toBe(true);
  expect(askInWords('PowerShell', { command: "Set-Content new.txt 'x'", keep: true })).toMatchObject({ loses: true });
  expect(askInWords('PowerShell', { command: "Set-Content new.txt 'x'", keep: true })?.vars).toBeUndefined();
  const before = pids.length;
  expect((await dispatchPowerShell({ command: 'ls', keep: true }, { cwd: dir, machine, sessionId: 'a' })).output).toBe(POWERSHELL_NOBODY_ASKED);
  expect((await run('1', null)).output).toContain('keep needs a chat');
  expect(pids).toHaveLength(before);
});

real('variables, functions and the folder stay, for this chat only', async () => {
  const first = await run("$a = 5; function Twice($n) { 2 * $n }; Set-Location '안'; '첫째'");
  expect(first).toMatchObject({ exitCode: 0, stderr: '', stdout: expect.stringMatching(/^첫째\r?\n$/u) });
  expect(first.output).toContain('new: nothing of an earlier script');
  expect(first.output).toContain(`Folder now: ${join(dir, '안')}`);
  const next = await run('Twice $a\n(Get-Location).Path');
  expect(next.stdout.split(/\r?\n/u)).toEqual(['10', join(dir, '안'), '']);
  expect(next.output).not.toContain('nothing of an earlier script');
  expect((await run('"[$a]"', 'b')).stdout).toMatch(/^\[\]/u);
  expect((await run('"[$a]"', 'a', {}, {})).stdout).toMatch(/^\[\]/u); // without keep: a run of its own
}, 60_000);

real('errors, mistakes and exit codes come back as in a single run, and the session goes on', async () => {
  expect(await run("Get-Item nothing-here; 'after'")).toMatchObject({ exitCode: 0, stdout: expect.stringContaining('after'), stderr: expect.stringContaining('nothing-here') });
  expect(await run("1/0; 'after'")).toMatchObject({ exitCode: 0, stdout: expect.stringContaining('after') });
  expect(await run("throw 'stop'; 'never'")).toMatchObject({ exitCode: 1, stdout: '', stderr: expect.stringContaining('stop') });
  expect((await run('Get-Item nothing-here')).exitCode).toBe(1);
  expect((await run('exit 7')).exitCode).toBe(7);
  const mistake = await run("'early'\nif (");
  expect(mistake).toMatchObject({ exitCode: 64, stdout: '' }); expect(mistake.output).toMatch(/Line 2, column \d+: /u);
  expect((await run('[Console]::In.ReadLine(); "still $a"')).stdout).toContain('still 5'); // a program that reads its input never gets the next script
  expect((await run("[Console]::Out.Write('no line end' + [char]30 + 'x')")).stdout).toBe('no line end\u001ex');
}, 60_000);

real('between two scripts the session holds no folder, and .NET finds the folder of the script', async () => {
  const folder = join(dir, 'held'); mkdirSync(folder);
  await run(`Set-Location '${folder}'`);
  expect((await run("[IO.File]::WriteAllText('net.txt', 'x')")).exitCode).toBe(0); expect(existsSync(join(folder, 'net.txt'))).toBe(true);
  renameSync(folder, `${folder}-2`); expect(existsSync(folder)).toBe(false); // refused on Windows while a program stands in it
  expect((await run(`Set-Location '${dir}'; 'goes on'`)).stdout).toContain('goes on');
}, 60_000);

real('one script at a time; a stopped one takes the session with it and says so', async () => {
  await run('1'); const pid = pids.at(-1)!, person = new AbortController();
  const slow = run('while ($true) { Start-Sleep 1 }', 'a', { signal: person.signal });
  await Bun.sleep(300);
  expect((await run('2')).output).toContain('still busy');
  person.abort();
  const stopped = await slow;
  expect(stopped.aborted).toBe(true); expect(stopped.output).toContain('has ended, and its variables');
  expect(await gone(pid)).toBe(true); expect(keptFolder('a', pwsh!)).toBeUndefined();
  const again = await run('"[$a]"');
  expect(again.stdout).toMatch(/^\[\]/u); expect(again.output).toContain('new: nothing of an earlier script');
  const time = await run('$b = 1; Start-Sleep 30', 'a', {}, { keep: true, timeout: 1_500 }); // Source: src/tool-runtime/shell-watchdog.ts (above its smallest time)
  expect(time.timedOut).toBe(true); expect(time.output).toContain('has ended, and its variables');
  const itself = await run('[Environment]::Exit(3)');
  expect(itself.exitCode).toBe(3); expect(itself.output).toContain('has ended, and its variables');
}, 90_000);

real('the PowerShell leaves by itself when its chat is deleted', async () => {
  await run('1'); const pid = pids.at(-1)!;
  expect(alive(pid)).toBe(true);
  endKept('a');
  expect(await gone(pid)).toBe(true);
}, 60_000);
