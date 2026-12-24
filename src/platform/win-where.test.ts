import { expect, test } from 'bun:test';
import { whereHits, windowsPathHits } from './win-where.js';

const KO = 'C:\\Users\\홍길동\\AppData\\Local\\elanous\\tools\\node', WIN = 'C:\\Windows\\System32';
const env = { Path: `${WIN};"${KO}";.;D:\\other`, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
const files = new Set([`${KO}\\node.exe`, 'D:\\other\\node.cmd', '.\\node.exe']);
const has = (path: string) => files.has(path);
// what the test PC's where.exe wrote under code page 949, read as UTF-8
const cp949 = new TextDecoder().decode(new Uint8Array([...'C:\\Users\\'].map(c => c.charCodeAt(0)).concat([0xc8, 0xab, 0xb1, 0xe6, 0xb5, 0xbf], [...'\\node.exe\r\n'].map(c => c.charCodeAt(0)))));

test('a folder where.exe printed in the PC\'s own character set is found again, in PATH order, never through a relative entry', () => {
  expect(cp949).not.toContain('홍길동');
  for (const answer of [cp949, 'C:\\Users\\???\\node.exe\r\n', 'C:\\Users\\ȫ\\node.exe']) {
    expect(whereHits(answer, 'node', env, has)).toEqual([`${KO}\\node.exe`, 'D:\\other\\node.cmd']);
  }
});

test('an ASCII answer is taken as it is, without touching the disk', () => {
  expect(whereHits('C:\\nodejs\\node.exe\r\nD:\\node.exe\r\n', 'node', env, () => { throw new Error('disk'); })).toEqual(['C:\\nodejs\\node.exe', 'D:\\node.exe']);
});

test('a program is found by the ending Windows starts it with, never by the shell script npm puts beside it', () => {
  const pc = { Path: 'C:\\npm;C:\\Elanous\\bin;C:\\claude', PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  const on = new Set(['C:\\npm\\codex', 'C:\\npm\\codex.cmd', 'C:\\Elanous\\bin\\eln.cmd', 'C:\\claude\\claude.exe', 'C:\\npm\\only-a-script']);
  const first = (name: string) => windowsPathHits(name, pc, path => on.has(path))[0];
  expect(first('eln')).toBe('C:\\Elanous\\bin\\eln.cmd');
  expect(first('codex')).toBe('C:\\npm\\codex.cmd');
  expect(first('claude')).toBe('C:\\claude\\claude.exe');
  expect(first('only-a-script')).toBeUndefined();
  expect(first('grok')).toBeUndefined();
});
