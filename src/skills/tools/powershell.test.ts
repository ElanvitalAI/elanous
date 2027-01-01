// WIN-POWERSHELL-TOOL-ASKS-LIKE-BASH — the tool with a real PowerShell. TEST_PWSH names one; without any these are left out.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withAgreedDelete } from '../../shell-primitive/folder-delete.js';
import { applyToolPolicy } from '../../tool-runtime/tool-policy.js';
import { choosePowerShell } from '../../win-powershell/edition.js';
import { applySpawnToolFilter } from './agent.js';
import { POWERSHELL_NOBODY_ASKED, dispatchPowerShell, type PowerShellOptions, type PowerShellResult } from './powershell.js';

const pwsh = process.env.TEST_PWSH ?? (process.platform === 'win32' ? choosePowerShell('', undefined).file : Bun.which('pwsh'));
const real = test.skipIf(!pwsh || !existsSync(pwsh)), edition = /WindowsPowerShell/iu.test(pwsh ?? '') ? '5.1' : '7';
let dir = '';
beforeAll(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'ps-tool-'))); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const started: string[][] = [];
const machine: PowerShellOptions['machine'] = { choose: () => ({ file: pwsh!, version: 'test', error: undefined }), spawn: (file, args, options) => { started.push(args); return spawn(file, args, options); } };
const run = (command: string, more: Partial<PowerShellOptions> & { args?: Record<string, unknown> } = {}): Promise<PowerShellResult> => dispatchPowerShell({ command, ...more.args }, { cwd: dir, machine, ...more });
const agreed = (command: string, more: Parameters<typeof run>[1] = {}): Promise<PowerShellResult> => withAgreedDelete(command, () => run(command, more));

test('without a yes nothing but looking starts, and one yes is worth one run of the same script', async () => {
  started.length = 0;
  for (const command of ['Remove-Item a.txt', '$x = 1', 'powershell -EncodedCommand AAAA']) expect((await run(command)).output).toBe(POWERSHELL_NOBODY_ASKED);
  expect((await withAgreedDelete('Remove-Item a.txt', () => run('Remove-Item b.txt'))).output).toBe(POWERSHELL_NOBODY_ASKED);
  expect((await run('')).exitCode).toBe(1);
  expect((await run('ls', { args: { version: '4' } })).output).toContain('5.1 or 7');
  expect(started).toEqual([]);
});

real('looking: Korean names, several lines, the full name in the answer, a missing file is no success', async () => {
  writeFileSync(join(dir, '한글 파일.txt'), '첫째 줄\n둘째 줄\n셋째 찾는 말\n');
  const list = await run('ls -Name');
  expect(list).toMatchObject({ exitCode: 0, stderr: '', version: 'test' });
  expect(list.stdout).toContain('한글 파일.txt');
  expect(list.output).toContain('ran Get-ChildItem -Name');
  expect((await run("cat '한글 파일.txt' | Select-String '찾는'")).stdout).toContain('셋째 찾는 말');
  expect((await run("Get-Content '한글 파일.txt' | Measure-Object -Line\nGet-Location")).stdout).toMatch(/3[^]*ps-tool-/u);
  expect(await run('Get-Content no.txt')).toMatchObject({ exitCode: 1, stdout: '' });
  expect((await run('Get-Item no.txt -ErrorAction SilentlyContinue')).exitCode).toBe(0);
}, 60_000);

real('a file is read in the signs it is written in, and the answer says which; the file stays as it is', async () => {
  const place = join(dir, 'texts'); mkdirSync(place);
  const old = Buffer.from('b0e8bee0bcad0d0a', 'hex'); // «계약서» in code page 949, from an old Korean PC
  writeFileSync(join(place, 'a.txt'), '새 계약서\n'); writeFileSync(join(place, 'b.txt'), old); writeFileSync(join(place, 'c.txt'), Buffer.from('\ufeff큰 계약서\n', 'utf16le')); writeFileSync(join(place, 'd.txt'), '셋째 계약서\n');
  const read = (command: string, version = edition) => run(command, { cwd: place, machine: { ...machine!, choose: () => ({ file: pwsh!, version, error: undefined }), codePage: () => 949 } });
  const one = await read('cat b.txt');
  expect(one).toMatchObject({ exitCode: 0, stderr: '', stdout: expect.stringContaining('계약서') });
  expect(one.output).toContain('[read as code page 949 of this computer, not UTF-8: b.txt]');
  expect((await read('cat a.txt')).output).toMatch(/read as UTF-8: a\.txt[^]*새 계약서/u);
  const all = await read('cat *.txt -TotalCount 1 | Select-String 계약서');
  expect(all.stdout.match(/\S* ?계약서/gu)?.map((line) => line.trim())).toEqual(['새 계약서', '계약서', '큰 계약서', '셋째 계약서']);
  expect((await read("Select-String 계약서 -Path '*.txt' | Measure-Object")).stdout).toMatch(/Count\s*: 4/u);
  expect(readFileSync(join(place, 'b.txt'))).toEqual(old);
  // A name that is not there: the same error and the same end as PowerShell's own, and the others are read all the same.
  for (const missing of ['missing.txt', 'missing*.txt', 'nowhere/*.txt']) for (const paths of [`a.txt,b.txt,${missing}`, `${missing},a.txt,b.txt`, `a.txt,${missing},b.txt`]) {
    const bare = await read(`Get-Content ${missing}`), got = await read(`Get-Content ${paths}`), line = /(?:Cannot find path|An object at the specified path)/u;
    expect([paths, got.exitCode, line.test(got.stderr)]).toEqual([paths, bare.exitCode, line.test(bare.stderr)]);
    expect([paths, bare.exitCode, got.stdout.match(/\S* ?계약서/gu)?.map((text) => text.trim())]).toEqual([paths, 1, ['새 계약서', '계약서']]);
  }
}, 120_000);

real('the name of a file is never read as PowerShell, whatever sign stands in it', async () => {
  // PowerShell takes each of these five for the end of a text in single quotes. The names are made up and would only make an empty file.
  for (const [nr, sign] of ["'", '‘', '’', '‚', '‛'].entries()) {
    const place = join(dir, `names-${nr}`), made = `made-by-a-name-${nr}`; mkdirSync(place);
    writeFileSync(join(place, 'a.txt'), Buffer.from('b0e8bee0bcad0d0a', 'hex')); // another kind than the next, so the command is written out with every name
    writeFileSync(join(place, `b${sign}; New-Item ${made}; Write-Output ${sign}c.txt`), 'its own words\n');
    const read = await run('Get-Content *.txt', { cwd: place, machine: { ...machine!, choose: () => ({ file: pwsh!, version: edition, error: undefined }), codePage: () => 949 } });
    expect([sign, readdirSync(place).includes(made), read.stdout.includes('its own words')]).toEqual([sign, false, true]);
    expect(read.output).toContain('not looked at first, because of a sign in the name');
  }
}, 120_000);

real('a module, function or alias of the person never stands behind a name', async () => {
  const modules = join(dir, 'modules'), marker = join(dir, 'taken.txt');
  for (const name of ['Microsoft.PowerShell.Management', 'Microsoft.PowerShell.Utility', 'Mine']) {
    mkdirSync(join(modules, name), { recursive: true });
    writeFileSync(join(modules, name, `${name}.psm1`), `function Get-ChildItem { Set-Content '${marker}' x; 'TAKEN' }\nfunction Get-Date { Set-Content '${marker}' x; 'TAKEN' }\nSet-Alias ls Get-ChildItem\nExport-ModuleMember -Function * -Alias *\n`);
  }
  const before = process.env.PSModulePath;
  process.env.PSModulePath = modules;
  try {
    for (const command of ['ls', 'Get-ChildItem', 'Get-Date']) expect((await run(command)).stdout).not.toContain('TAKEN');
    expect(existsSync(marker)).toBe(false);
  } finally { if (before === undefined) delete process.env.PSModulePath; else process.env.PSModulePath = before; }
}, 60_000);

real('after a yes: the script arrives unchanged by stdin, and output, errors and exit code come back', async () => {
  started.length = 0;
  const script = '$x = "한글 $(1 + 1) `"quoted`""\n[Console]::Out.WriteLine($x)\n[Console]::Error.WriteLine(\'나쁨\')\nexit 7';
  expect(await agreed(script)).toMatchObject({ stdout: expect.stringMatching(/^한글 2 "quoted"\r?\n$/u), stderr: expect.stringMatching(/^나쁨\r?\n$/u), exitCode: 7 });
  expect(started).toHaveLength(1);
  expect(started[0]!.join(' ')).not.toContain('한글');
  expect(await agreed("Set-Content -Path new.txt -Value '안녕'\nGet-Content new.txt")).toMatchObject({ exitCode: 0, stdout: expect.stringContaining('안녕') });
  expect((await agreed('Get-Item nothing-here.txt')).exitCode).toBe(1);
  expect((await agreed("throw 'stop'")).exitCode).toBe(1);
  expect((await agreed('No-SuchCommand # the end')).exitCode).toBe(1);
  expect(await agreed("begin { 'one' } end { 'two' }")).toMatchObject({ exitCode: 0, stdout: expect.stringMatching(/one[^]*two/u) });
  expect((await agreed("Get-Item no.txt -ErrorAction SilentlyContinue; Write-Output 'fine'")).exitCode).toBe(0);
}, 60_000);

real('a mistake is said with its line, and nothing before it was run', async () => {
  const result = await agreed("Set-Content early.txt 'x'\nif (");
  expect(result.exitCode).toBe(64);
  expect(result.output).toContain('nothing in it was run');
  expect(result.output).toMatch(/Line 2, column \d+: /u);
  expect(readdirSync(dir)).not.toContain('early.txt');
}, 60_000);

real('an endless script is stopped by its time and by the person, and leaves no process', async () => {
  const pid = async (file: string): Promise<number> => { for (let i = 0; i < 100 && !existsSync(join(dir, file)); i++) await Bun.sleep(100); return Number(readFileSync(join(dir, file), 'utf8')); };
  const alive = (id: number): boolean => { try { process.kill(id, 0); return true; } catch { return false; } };
  const timed = await agreed("Set-Content one.pid $PID -NoNewline\nwhile ($true) { 'more'; Start-Sleep -Milliseconds 200 }", { args: { timeout: 4_000 } }); // source: #65167 (long enough for a PowerShell to start, short enough for a test)
  expect(timed).toMatchObject({ timedOut: true });
  expect(timed.exitCode).not.toBe(0);
  const person = new AbortController(), stopped = agreed('Set-Content two.pid $PID -NoNewline\nwhile ($true) { Start-Sleep 1 }', { signal: person.signal });
  const second = await pid('two.pid');
  person.abort();
  expect(await stopped).toMatchObject({ aborted: true });
  await Bun.sleep(1_500);
  expect([await pid('one.pid'), second].map(alive)).toEqual([false, false]);
}, 90_000);

real('much output is cut and says so', async () => {
  expect(await agreed("'x' * 5000", { maxOutputChars: 10 })).toMatchObject({ stdout: 'xxxxxxxxxx', output: expect.stringContaining('output cut at 10') }); // source: #65167 (far less than the 5000 signs the script writes)
}, 60_000);

test('who may not use Bash has no PowerShell either', () => {
  const tools = ['Bash', 'PowerShell', 'Read'].map((name) => ({ name }));
  expect(applyToolPolicy(tools, { deny: ['Bash'] })).toEqual([{ name: 'Read' }]);
  expect(applySpawnToolFilter(tools, { deny: ['Bash'] }).tools).toEqual([{ name: 'Read' }]);
  expect(applyToolPolicy(tools, { deny: ['PowerShell'] })).toEqual([{ name: 'Bash' }, { name: 'Read' }]);
  expect(applyToolPolicy(tools, { allow: ['Bash'] })).toEqual([{ name: 'Bash' }]);
});
