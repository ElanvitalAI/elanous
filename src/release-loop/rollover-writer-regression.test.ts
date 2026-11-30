import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { addItem, listChecklist, rolloverYellowAtCut, setWriterIf } from './checklist.js';
import { moveMany } from './feature-store.js';

let dir = '';
afterEach(() => { resetElanousConfigDir(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ''; });
function setup() { dir = mkdtempSync(join(tmpdir(), 'rollover-writer-')); setElanousConfigDir(dir); }
function seed(id: string) { addItem('9.9.1', { id, title: id, owner: 'OP' }); }
function writer(version: string, id: string) { return listChecklist(version).items.find(i => i.id === id)?.writer; }
function assign(id: string, to: string | null, expectedWriter: string | null = null) {
  return setWriterIf('9.9.1', id, { expectedOwner: 'OP', expectedWriter, to, actor: 'OP', reason: 'test' });
}

test('bulk move retains effective writer and lease time; releases do not resurrect target writer', () => {
  setup(); seed('A'); seed('B');
  expect(assign('A', 'HAND-08').outcome).toBe('swapped');
  expect(assign('B', 'HAND-09').outcome).toBe('swapped');
  expect(assign('B', null, 'HAND-09').outcome).toBe('swapped');
  const before = writer('9.9.1', 'A');
  moveMany(['A', 'B'], '9.9.1', '9.9.2', 'OP');
  expect(writer('9.9.2', 'A')).toEqual(before);
  expect(writer('9.9.2', 'B')).toBeUndefined();
  expect(setWriterIf('9.9.2', 'A', { expectedOwner: 'OP', expectedWriter: 'HAND-08', to: null, actor: 'OP', reason: 'release' }).outcome).toBe('swapped');
});

test('mid-batch SQL failure rolls back assignments, evidence, and writer events', () => {
  setup(); seed('A'); seed('B'); assign('A', 'HAND-08');
  const before = writer('9.9.1', 'A');
  const db = new Database(join(dir, 'release', 'features.sqlite'));
  db.run("CREATE TRIGGER reject_b BEFORE UPDATE OF version ON assignments WHEN OLD.feature_id = 'B' BEGIN SELECT RAISE(ABORT, 'injected'); END"); db.close();
  expect(() => moveMany(['A', 'B'], '9.9.1', '9.9.2', 'OP')).toThrow('injected');
  expect(listChecklist('9.9.1').items.map(i => i.id).sort()).toEqual(['A', 'B']);
  expect(listChecklist('9.9.2').items).toEqual([]);
  expect(listChecklist('9.9.2').history.filter(e => e.field === 'move' || e.field === 'writer')).toEqual([]);
  expect(writer('9.9.1', 'A')).toEqual(before);
});

test('cut copy retains effective writer and source, is idempotent, and conflict rolls back all', () => {
  setup(); seed('A'); seed('B'); assign('A', 'HAND-08');
  const before = writer('9.9.1', 'A');
  addItem('9.9.2', { id: 'B', title: 'conflict', owner: 'OP' }, { allowDuplicateId: true });
  expect(() => rolloverYellowAtCut('9.9.1', '9.9.2')).toThrow('B');
  expect(listChecklist('9.9.2').items.map(i => i.id)).toEqual(['B']);
  const copied = rolloverYellowAtCut('9.9.1', '9.9.3');
  expect(copied.sort()).toEqual(['A', 'B']);
  expect(writer('9.9.3', 'A')).toEqual(before);
  expect(writer('9.9.1', 'A')).toEqual(before);
  expect(rolloverYellowAtCut('9.9.1', '9.9.3')).toEqual([]);
});
