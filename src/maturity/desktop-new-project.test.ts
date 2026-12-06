import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  checkFolderName,
  folderDisplayName,
  moveTargets,
  newProjectChatRoute,
  newProjectErrorLine,
  parseDesktopNewProjectPolicy,
  projectForExactFolder,
} from './desktop-new-project';

const REPO_ROOT = join(import.meta.dir, '../..');
const policy = parseDesktopNewProjectPolicy(parse(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-new-project.yaml'), 'utf8')));

test('the pack: a relative parent folder and the name cap', () => {
  expect(policy).toEqual({ parent: 'Elanous', nameMax: 80 });
  for (const parent of ['/abs', '~/x', '../up', 'a/../b', '.hidden', 'C:\\x', '']) {
    expect(() => parseDesktopNewProjectPolicy({ version: 1, new_folder: { parent, name_max: 80 } })).toThrow('new_folder.parent');
  }
  expect(() => parseDesktopNewProjectPolicy({ version: 1, new_folder: { parent: 'a', name_max: 81 } })).toThrow('new_folder.name_max');
  expect(() => parseDesktopNewProjectPolicy({ version: 2, new_folder: { parent: 'a', name_max: 8 } })).toThrow('version');
  expect(parseDesktopNewProjectPolicy({ version: 1, new_folder: { parent: 'Work/Elanous', name_max: 40 } })).toEqual({ parent: 'Work/Elanous', nameMax: 40 });
});

test('a typed name → one folder level; bad names are said in one line', () => {
  expect(checkFolderName('  Shop website ', policy)).toEqual({ ok: true, name: 'Shop website' });
  expect(checkFolderName('웹사이트 v2', policy)).toEqual({ ok: true, name: '웹사이트 v2' });
  expect(checkFolderName('', policy)).toEqual({ ok: false, error: 'invalid_name', message: 'Type a name for the project.' });
  for (const bad of ['a/b', '..\\x', 'con:1', 'what?', '.git', 'dots.', 'tab\there']) expect([bad, checkFolderName(bad, policy).ok]).toEqual([bad, false]);
  expect(checkFolderName('x'.repeat(81), policy)).toEqual({ ok: false, error: 'invalid_name', message: 'Use at most 80 characters.' });
});

test('the same folder = the same project · folder name · chat route · error lines', () => {
  const projects = [{ id: 'p1', name: 'shop', primaryFolder: '/w/me/shop' }, { id: 'p2', name: 'notes' }];
  expect(projectForExactFolder(projects, '/w/me/shop/')?.id).toBe('p1');
  expect(projectForExactFolder(projects, '/w/me/shop2')).toBe(null);
  expect(folderDisplayName('/w/me/blog/')).toBe('blog');
  expect(folderDisplayName('C:\\Users\\me\\blog')).toBe('blog');
  expect(newProjectChatRoute('p 1')).toBe('/app/chat/?project=p%201');
  expect(newProjectErrorLine('folder_exists', 'shop')).toBe('A folder named «shop» already exists. Open it instead, or pick another name.');
  expect(newProjectErrorLine('teapot', 'shop')).toBe('The project could not be created. Try again.');
});

test('Move to project: the other projects, then «No project» only for a chat that has one', () => {
  const projects = [{ id: 'p1', name: 'shop' }, { id: 'p2', name: 'blog' }];
  expect(moveTargets(projects, null)).toEqual([{ projectId: 'p1', label: 'shop' }, { projectId: 'p2', label: 'blog' }]);
  expect(moveTargets(projects, 'p1')).toEqual([{ projectId: 'p2', label: 'blog' }, { projectId: null, label: 'No project' }]);
  expect(moveTargets([], null)).toEqual([]);
});
