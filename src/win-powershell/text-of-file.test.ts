import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onlyLooks } from './reading.js';
import { asWritten, reach, writtenIn } from './text-of-file.js';

const dir = mkdtempSync(join(tmpdir(), 'signs-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const put = (name: string, bytes: Uint8Array | string): string => { writeFileSync(join(dir, name), bytes); return join(dir, name); };
const old = Buffer.from('b0e8bee0bcad', 'hex');

test('the bytes say it: a mark, valid UTF-8, or the code page of the PC', async () => {
  expect(await writtenIn(put('plain.txt', 'only ascii'))).toBe('UTF8');
  expect(await writtenIn(put('empty.txt', ''))).toBe('UTF8');
  expect(await writtenIn(put('mark.txt', '\ufeff한글'))).toBe('UTF8');
  expect(await writtenIn(put('wide.txt', Buffer.from('\ufeff한글', 'utf16le')))).toBe('Unicode');
  expect(await writtenIn(put('old.txt', old))).toBe('page');
  expect(await writtenIn(put('cut.txt', Buffer.from('한글').subarray(0, 5)))).toBe('page');
  expect(await writtenIn(put('long.txt', Buffer.concat([Buffer.alloc(1024 * 1024 - 1, 97), Buffer.from('한글')])))).toBe('UTF8'); // a sign lies across two pieces
  expect(await writtenIn(join(dir, 'no.txt'))).toBeNull();
  expect(await writtenIn(dir)).toBeNull();
});

test('each version is told in its own words; what is not known stays as it was', async () => {
  const said = (command: string, version: string, page: number | null) => asWritten(onlyLooks(command)!, dir, version, () => page);
  expect((await said('cat old.txt', '5.1', 949)).script).toEndWith("Get-Content -Path 'old.txt' -Encoding Default");
  expect((await said('cat old.txt', '7.6.11', 949)).script).toEndWith('-Encoding 949');
  expect(await said('cat old.txt', '7.6.11', null)).toMatchObject({ script: expect.stringMatching(/-Encoding ansi$/u), said: ['[read as code page of this computer, not UTF-8: old.txt]'] });
  expect((await said('cat old.txt', '7.6.11', 65001)).said[0]).toContain('not all of it');
  for (const command of ['cat no.txt', 'cat old.txt -Encoding oem', 'ls']) expect(await said(command, '7', 949)).toEqual({ script: onlyLooks(command)!.script, said: [] });
});

test('a folder of large logs is looked at within one limit, and the rest is read as before and named', async () => {
  const look = onlyLooks('cat a.log,b.log,old.txt')!, big = Buffer.alloc(3 * 1024 * 1024, 97);
  put('a.log', big); put('b.log', big); put('old.txt', old);
  const { script, said } = await asWritten(look, dir, '7.6.11', () => 949, reach(3.5 * 1024 * 1024));
  expect(script).toContain(`a.log' -Encoding UTF8`);
  expect(script).toMatch(/b\.log','[^']*old\.txt'(?: \}|$)/u);
  expect(said).toEqual(['[read as UTF-8: a.log]', '[too much to look at first, so read as PowerShell reads it by itself; old Korean text may look broken: b.log, old.txt]']);
  expect((await asWritten(look, dir, '7.6.11', () => 949, reach(undefined, 0))).script).toBe(look.script);
});

test('while files are looked at, everything else goes on', async () => {
  put('wait.log', Buffer.alloc(24 * 1024 * 1024, 97));
  let turns = 0, looking = true;
  const beat = (): void => { turns++; if (looking) setImmediate(beat); };
  setImmediate(beat);
  try { await writtenIn(join(dir, 'wait.log')); } finally { looking = false; }
  // Source: #65250 — 24 MB in pieces of 256 KB are 96 looks with a turn of everything else between them; a look in one go leaves none.
  expect(turns).toBeGreaterThan(48);
});

test('a device, a pipe and a folder are never opened', async () => {
  for (const name of ['CON', 'nul', 'C:\\work\\con.txt', 'aux.log', 'COM1', 'lpt9.txt', '\\\\.\\pipe\\x', '\\\\.\\PhysicalDrive0', '\\\\?\\GLOBALROOT\\x', '\\\\server\\pipe\\x', 'CONIN$']) expect([name, await writtenIn(name)]).toEqual([name, null]);
  expect(await writtenIn(put('console.txt', '한글'))).toBe('UTF8');
  if (process.platform === 'win32') return;
  const pipe = join(dir, 'waits');
  expect(spawnSync('mkfifo', [pipe]).status).toBe(0);
  expect(await writtenIn(pipe)).toBeNull();
});

test('a name with a sign that ends a text for PowerShell, a control sign or a line break stays out of the command', async () => {
  const place = join(dir, 'odd'); mkdirSync(place);
  writeFileSync(join(place, 'a.txt'), old);
  const look = onlyLooks('cat *.txt')!, read = () => asWritten(look, place, '7', () => 949);
  for (const sign of ["'", '‘', '’', '‚', '‛', '\n', '\u001b', '\u2028', '\u202e'].slice(0, process.platform === 'win32' ? 5 : 9)) {
    const name = `b${sign}; Get-Date; ${sign}c.txt`;
    writeFileSync(join(place, name), 'plain');
    const { script, said } = await read();
    expect([sign, script]).toEqual([sign, look.script]);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('because of a sign in the name');
    expect(said[0]).not.toMatch(/[\n\u001b\u2028\u202e]/u);
    rmSync(join(place, name));
  }
  // One kind of text: the command stays as it was written and no name of the disk comes into it, so the sign does not matter.
  rmSync(join(place, 'a.txt')); writeFileSync(join(place, "it's.txt"), 'plain');
  expect(await read()).toEqual({ script: `${look.script} -Encoding UTF8`, said: ["[read as UTF-8: it's.txt]"] });
});

test('a name that is no text file stays in the command, in its place', async () => {
  put('new.txt', '한글'); put('old.txt', old);
  const script = async (command: string) => (await asWritten(onlyLooks(command)!, dir, '7', () => 949)).script.replaceAll(`${dir}/`, '').replaceAll(`${dir}\\`, '');
  const get = 'Microsoft.PowerShell.Management\\Get-Content';
  expect(await script('Get-Content new.txt,no.txt,old.txt,gone.txt')).toBe(`& { ${get} -LiteralPath 'new.txt','no.txt' -Encoding UTF8; ${get} -LiteralPath 'old.txt','gone.txt' -Encoding 949 }`);
  expect(await script('Get-Content no.txt,new.txt,old.txt')).toBe(`& { ${get} -LiteralPath 'no.txt','new.txt' -Encoding UTF8; ${get} -LiteralPath 'old.txt' -Encoding 949 }`);
  expect(await script('Get-Content new.txt,none*.md,old.txt')).toBe(`& { ${get} -LiteralPath 'new.txt' -Encoding UTF8; ${get} -Path 'none*.md'; ${get} -LiteralPath 'old.txt' -Encoding 949 }`);
});

test('a folder or a registry that does not answer, and more files than are looked at: read as before in time, and said', async () => {
  const look = onlyLooks('cat *.many')!, never = () => new Promise<never>(() => {}), from = performance.now();
  expect(await asWritten(look, dir, '7', () => 949, reach(undefined, 60), never)).toEqual({ script: look.script, said: [expect.stringMatching(/read as PowerShell reads it by itself.*\*\.many\]/u)] });
  put('old.txt', old);
  expect(await asWritten(onlyLooks('cat old.txt')!, dir, '7', never, reach(undefined, 60))).toMatchObject({ script: expect.stringMatching(/-Encoding ansi$/u), said: ['[read as code page of this computer, not UTF-8: old.txt]'] });
  // Source: #65250 — two waits of 60 ms each; the registry alone was given 3 s before.
  expect(performance.now() - from).toBeLessThan(2_000);
  const many = await asWritten(look, dir, '7', () => 949, reach(), async () => Array.from({ length: 2_001 }, (_, nr) => `${nr}.many`));
  expect(many).toEqual({ script: look.script, said: [expect.stringContaining('*.many (2001 files)')] });
});
