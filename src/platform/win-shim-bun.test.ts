import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expandShimBun, healShims } from './win-shim-bun.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const HOME = 'C:\\Users\\홍길동', BUN = `${HOME}\\AppData\\Local\\Elanous\\runtime\\bun\\1.4.2\\bun.exe`;
const shim = (bun: string) => `@echo off\r\nrem elanous-wrapper\r\n"${bun}" "%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs" %*\r\n`;
const GARBLED = shim('C:\\Users\\???\\AppData\\Local\\Elanous\\runtime\\bun\\1.4.2\\bun.exe'); // the real file 0.4.24 left (12-23 test PC)
const bin = (files: Record<string, string>) => {
  const root = mkdtempSync(join(tmpdir(), 'shim-heal-')); roots.push(root);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return { root, text: (name: string) => readFileSync(join(root, name), 'utf8') };
};
const here = (path: string) => path === BUN;

test('both command files 0.4.24 garbled under a Korean account name run again, in plain ASCII', () => {
  const dir = bin({ 'elanous.cmd': GARBLED, 'eln.cmd': GARBLED });
  expect(healShims(dir.root, { USERPROFILE: HOME }, here)).toEqual(['elanous.cmd', 'eln.cmd']);
  for (const name of ['elanous.cmd', 'eln.cmd']) {
    const named = /^"([^"]+)"/m.exec(dir.text(name))![1]!;
    expect(dir.text(name)).toBe(shim(named));
    expect(dir.text(name)).toMatch(/^[\x09-\x7e]+$/);
    expect(expandShimBun(named, 'C:\\unused\\eln.cmd', { USERPROFILE: HOME })).toBe(BUN);
  }
  expect(readdirSync(dir.root).sort()).toEqual(['elanous.cmd', 'eln.cmd']);
  expect(healShims(dir.root, { USERPROFILE: HOME }, here)).toEqual([]);
});

test('a file that works, a person\'s own file and one whose bun is gone are left byte for byte', () => {
  const kept = { good: shim('C:\\Users\\kim\\bun.exe'), edited: `${GARBLED}rem my own line\r\n`, foreign: GARBLED.replace('rem elanous-wrapper', 'rem mine') };
  for (const text of Object.values(kept)) {
    const dir = bin({ 'eln.cmd': text });
    expect(healShims(dir.root, { USERPROFILE: HOME }, here)).toEqual([]);
    expect(dir.text('eln.cmd')).toBe(text);
  }
  const gone = bin({ 'eln.cmd': GARBLED });
  expect(healShims(gone.root, { USERPROFILE: HOME }, () => false)).toEqual([]);
  expect(healShims(gone.root, { USERPROFILE: 'C:\\Users\\kim' }, here)).toEqual([]);
  expect(healShims(gone.root, {}, here)).toEqual([]);
  expect(gone.text('eln.cmd')).toBe(GARBLED);
});

test('COREFIX-51911: a broken file the person changed — program, script, line or line ending — stays byte for byte, and is named', () => {
  const changed = {
    script: GARBLED.replace('..\\current\\node_modules\\elanous\\bin\\elanous.mjs', '..\\mine\\elanous.mjs'),
    program: GARBLED.replace('Elanous\\runtime\\bun\\1.4.2\\bun.exe', 'mine\\bun.exe'),
    renamed: GARBLED.replace('\\bun.exe"', '\\node.exe"'),
    version: GARBLED.replace('1.4.2', 'mine'),
    argument: GARBLED.replace(' %*', ' --mine %*'),
    line: `${GARBLED}rem my own line\r\n`,
    ending: GARBLED.replaceAll('\r\n', '\n'),
  };
  for (const [what, text] of Object.entries(changed)) {
    expect([what, text]).not.toEqual([what, GARBLED]);
    const dir = bin({ 'eln.cmd': text, 'elanous.cmd': GARBLED }), left: string[] = [];
    expect([what, healShims(dir.root, { USERPROFILE: HOME }, () => true, name => left.push(name))]).toEqual([what, ['elanous.cmd']]);
    expect([what, dir.text('eln.cmd')]).toEqual([what, text]);
    expect([what, left]).toEqual([what, ['eln.cmd']]);
  }
});
