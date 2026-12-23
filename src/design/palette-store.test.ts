import { afterAll, afterEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPalettes, savePalette } from './palette-store.js';

const root = mkdtempSync(join(tmpdir(), 'palette-store-'));
const prior = process.env.ELANOUS_STATE_DIR;
afterEach(() => { if (prior === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prior; });
afterAll(() => { rmSync(root, { recursive: true, force: true }); });
const roles = { primary: '#112233', secondary: '#445566', accent: '#778899', surface: '#ffffff', text: '#000000' };
function git(dir: string, ...args: string[]) { return execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' }); }
function project(name: string) {
  const dir = join(root, name); mkdirSync(dir); git(dir, 'init', '-q');
  writeFileSync(join(dir, '.gitignore'), '.elanous/\n');
  return { kind: 'project' as const, projectRoot: dir };
}

test('round trips user and project palettes without crossing projects', () => {
  process.env.ELANOUS_STATE_DIR = join(root, 'state');
  const a = project('a'); const b = project('b');
  savePalette({ kind: 'user' }, 'Mine', roles); savePalette(a, 'Project', roles);
  expect(loadPalettes({ kind: 'user' })).toEqual([{ name: 'Mine', roles }]);
  expect(loadPalettes(a)).toEqual([{ name: 'Project', roles }]);
  expect(loadPalettes(b)).toEqual([]);
  expect(JSON.parse(readFileSync(join(a.projectRoot, '.elanous/design/palettes.json'), 'utf8'))).toEqual([{ name: 'Project', roles }]);
  expect(git(a.projectRoot, 'ls-files', '.elanous/design/palettes.json').toString()).toBe('');
});

test('accepts a plain git project without a gitignore', () => {
  const dir = join(root, 'plain'); mkdirSync(dir); git(dir, 'init', '-q');
  const scope = { kind: 'project' as const, projectRoot: dir };
  savePalette(scope, 'Plain', roles);
  expect(loadPalettes(scope)).toEqual([{ name: 'Plain', roles }]);
  expect(git(dir, 'ls-files', '.elanous/design/palettes.json').toString()).toBe('');
});

test('refuses tracked destinations and symlink escape', () => {
  const tracked = project('tracked'); const path = join(tracked.projectRoot, '.elanous/design/palettes.json');
  mkdirSync(join(tracked.projectRoot, '.elanous/design'), { recursive: true }); writeFileSync(path, '[]');
  git(tracked.projectRoot, 'add', '-f', '.elanous/design/palettes.json');
  expect(() => savePalette(tracked, 'No', roles)).toThrow(); expect(readFileSync(path, 'utf8')).toBe('[]');
  const linked = project('linked'); symlinkSync(root, join(linked.projectRoot, '.elanous'));
  expect(() => savePalette(linked, 'No', roles)).toThrow();
});
