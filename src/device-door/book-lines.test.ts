import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecRequestStore } from '../exec-requests/store.js';
import { setTakenDown } from './taken-down.js';
import { nextBookLine } from './book-lines.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
test('only completed visible guest book results can be selected, even after removal', () => {
  const root = mkdtempSync(join(tmpdir(), 'book-lines-')); roots.push(root);
  const store = new ExecRequestStore(root);
  expect(nextBookLine(root)).toBeNull();
  const w = store.create('guest book', undefined, 'device');
  store.save({ ...w, status: 'done', summary: 'Welcome (Ada)', seats: [{ seat: 'writer', title: 'writer', graphId: 'guest-book', status: 'done', runId: w.id }] });
  expect(nextBookLine(root)).toEqual({ id: w.id, text: 'Welcome (Ada)' });
  expect(nextBookLine(root, w.id)).toEqual({ id: w.id, text: 'Welcome (Ada)' });
  setTakenDown(root, w.id, true);
  expect(nextBookLine(root)).toBeNull();
  setTakenDown(root, w.id, false);
  expect(nextBookLine(root)?.text).toBe('Welcome (Ada)');
});
