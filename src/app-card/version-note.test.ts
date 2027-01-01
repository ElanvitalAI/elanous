import { expect, test } from 'bun:test';
import { countVersionFiles } from './version-note.js';

test('counts each file status without reading file contents', () => {
  expect(countVersionFiles([
    { path: 'one.ts', kind: 'added' },
    { path: 'two.ts', kind: 'changed' },
    { path: 'three.ts', kind: 'removed' },
  ])).toEqual({ added: 1, changed: 1, removed: 1 });
  expect(countVersionFiles([])).toEqual({ added: 0, changed: 0, removed: 0 });
});

test('rejects duplicate or invalid paths and statuses', () => {
  expect(() => countVersionFiles([{ path: 'one', kind: 'added' }, { path: 'one', kind: 'changed' }])).toThrow();
  expect(() => countVersionFiles([{ path: '', kind: 'added' }])).toThrow();
  expect(() => countVersionFiles([{ path: 'one', kind: 'other' } as never])).toThrow();
});

test('file metadata diff distinguishes additions, changes, removals and unchanged files', async () => {
  const { diffVersionFiles, makeVersionNote } = await import('./version-note.js');
  const files = diffVersionFiles({ 'old.ts': 'a', 'page.ts': 'b', 'same.ts': 'c' }, { 'new.ts': 'd', 'page.ts': 'e', 'same.ts': 'c' });
  expect(files).toEqual([{ path: 'old.ts', kind: 'removed' }, { path: 'page.ts', kind: 'changed' }, { path: 'new.ts', kind: 'added' }]);
  expect(makeVersionNote('목록 변경', files).counts).toEqual({ added: 1, changed: 1, removed: 1 });
});
