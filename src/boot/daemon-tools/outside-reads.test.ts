import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectFolderOutside, readsFromOutside } from './outside-reads.js';

let root: string, home: string, state: string, project: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'outside-reads-'))); home = join(root, 'home'); state = join(home, '.state'); project = join(home, 'project');
  for (const dir of [join(state, 'relay'), join(project, 'sub')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(project, 'a.txt'), 'a'); writeFileSync(join(state, 'b.txt'), 'b');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('a project counts only when its folder is clear of the state folder and of the home folder', () => {
  expect(projectFolderOutside(project, state, home)).toBe(project); expect(projectFolderOutside(join(root, 'home', 'project', 'sub'), state, home)).toBe(join(project, 'sub'));
  symlinkSync(state, join(root, 'looks-harmless'));
  for (const no of [undefined, '', home, root, '/', state, join(state, 'relay'), join(root, 'looks-harmless'), join(home, 'not-there')]) expect(projectFolderOutside(no, state, home)).toBeNull();
});
test('inside the project only, with every link followed; without a project nothing', () => {
  symlinkSync(join(state, 'b.txt'), join(project, 'link')); symlinkSync(state, join(project, 'folder'));
  const may = readsFromOutside('s', project), none = readsFromOutside('s', undefined);
  for (const [tool, args] of [['Read', { file_path: 'a.txt' }], ['Read', { path: join(project, 'a.txt') }], ['Grep', { pattern: 'x' }], ['Grep', { pattern: 'x', path: 'sub' }]] as const) { expect(may(tool, args)).toBe(true); expect(none(tool, args)).toBe(false); }
  for (const [tool, args] of [['Read', {}], ['Read', { file_path: '../.state/b.txt' }], ['Read', { file_path: 'link' }], ['Read', { file_path: 'folder/b.txt' }], ['Read', { file_path: join(state, 'b.txt') }], ['Read', { file_path: 'not-there' }],
    ['Read', { file_path: `${project}-other/a.txt` }], ['Grep', { pattern: 'x', path: 'folder' }], ['Grep', { pattern: 'x', path: '..' }], ['Grep', { pattern: 'x', path: '/' }]] as const) expect(may(tool, args)).toBe(false);
});
