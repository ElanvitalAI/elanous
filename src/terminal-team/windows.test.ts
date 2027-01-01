import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { programsOf } from './after-restart.js';
import { TeamFolder } from './letters.js';
import { claudeSettings, orderLine, startLine } from './start-line.js';
import { claudePath, plainRow, scriptsHeldBack, windowsHookCommand, windowsNotify, windowsWord } from './windows.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'team-win-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// The lines of these folders were typed on a Windows 11 PC and both orders came back from Codex and Claude Code (1 January 2027).
test('a folder with signs that cmd.exe reads stays one word', () => {
  expect(windowsWord('claude.cmd', 'C:\\R&D\\claude-make.json')).toBe(`'"C:\\R&D\\claude-make.json"'`);
  expect(windowsWord('claude.cmd', 'C:\\김 철수 (R&D) 100% O\'Brien ^x\\a.json')).toBe(`'C:\\김 철수 (R&D) 100% O''Brien ^x\\a.json'`);
  // An .exe is started without cmd.exe: there the quotes would be letters of the name.
  expect(windowsWord('claude.exe', 'C:\\R&D\\a.json')).toBe(`'C:\\R&D\\a.json'`);
  for (const word of ['C:\\%TEMP%\\a', 'C:\\x %Path% y\\a', 'C:\\a"b']) expect(() => windowsWord('codex.cmd', word)).toThrow('sign in its name');
});

test('the report setting of Codex has no double quote, and keeps the notify program of the person', () => {
  const folder = new TeamFolder(root, 'n', true), reports = folder.reports('make');
  const value = (Bun.TOML.parse(windowsNotify("C:\\O'Brien\\hook.ps1", reports, ['C:\\my tool.exe', 'two words'])) as { notify: string[] }).notify;
  expect(value.slice(-2)).toEqual(["C:\\O'Brien\\hook.ps1", reports]);
  expect(readFileSync(join(reports, 'then.txt'), 'utf8')).toBe('C:\\my tool.exe\ntwo words');
  expect(() => windowsNotify('h', reports, ['two\nlines'])).toThrow('line break');
  expect(readFileSync(folder.hook).subarray(0, 3).toString('hex')).toBe('efbbbf'); // 5.1 reads it in the code page of the PC without it
});

test('the start lines name the program itself, and nothing goes round the policy for scripts', () => {
  const folder = new TeamFolder(root, 's', true), first = orderLine('C:\\R&D\\o.md');
  const codex = startLine('codex', 'make', folder, first, [], 'codex.cmd'), claude = startLine('claude', 'make', folder, first, [], 'claude.cmd');
  expect(codex).toStartWith('codex.cmd -c check_for_update_on_startup=false -c ');
  expect(claude).toStartWith('claude.cmd --settings ');
  for (const line of [codex, claude]) expect(line).toEndWith(` '${first}'`);
  expect(startLine('eln', 'make', folder, first, [], 'eln.cmd')).toMatch(/^\$env:\w+='[^']+'; eln\.cmd; Remove-Item Env:\w+$/u);
  expect(codex + claude + JSON.stringify(claudeSettings(folder, 'make'))).not.toMatch(/ExecutionPolicy|Bypass/iu);
});

test('Claude Code gets its hook and its one right in the signs it reads', () => {
  expect(windowsHookCommand('C:\\R&D\\hook.ps1', 'C:\\R&D\\r')).toEndWith('-File "C:/R&D/hook.ps1" "C:/R&D/r"');
  for (const sign of ['$', '`', '“']) expect(() => windowsHookCommand(`C:\\a${sign}b`, 'r')).toThrow('sign in its name');
  expect(claudePath('C:\\Users\\kim\\orders')).toBe('/c/Users/kim/orders');
});

test('the programs of a team are found in the list of Windows, the shell around them is not', () => {
  const own = 'C:\\김 철수 (R&D)\\terminal-teams\\w1';
  const table = [
    `8712 C:\\WINDOWS\\system32\\cmd.exe /c ""C:\\t\\codex.cmd" -c "notify=['${own}\\reports-make']""`,
    `7228 "C:\\Program Files\\node\\node.exe"  "C:\\t\\node_modules\\@openai\\codex\\bin\\codex.js" -c "notify=['powershell.exe', '${own}\\reports-make']" "Read ${own}\\orders\\1.md"`,
    `9512 C:\\t\\codex.exe -c "notify=['powershell.exe', '${own}\\reports-make']"`,
    `4964 "C:\\t\\claude.exe"  --settings "${own}\\claude-look.json" "Read ${own}\\orders\\2.md"`,
    `11 notepad.exe "${own}\\orders\\1.md"`, '12 ',
  ].map(plainRow).join('\n');
  expect(programsOf(own.replaceAll('\\', '/'), table)).toEqual([{ pid: 7228, member: 'make' }, { pid: 9512, member: 'make' }, { pid: 4964, member: 'look' }]);
});

test('a person who lets no scripts run reads why, and how to allow them; nothing is changed for them', () => {
  for (const policy of ['RemoteSigned', 'Unrestricted', 'Bypass']) expect(scriptsHeldBack(policy)).toBeNull();
  expect(scriptsHeldBack('Restricted')).toContain('runs no scripts');
  expect(scriptsHeldBack('AllSigned')).toContain('only signed scripts');
  expect(scriptsHeldBack('')).toContain('could not be read');
});
