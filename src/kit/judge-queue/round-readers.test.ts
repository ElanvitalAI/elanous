import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { roundBoardIndex, roundBoardReader, roundConductorReader } from './round-readers.js';
import { readLedger } from '../fleet-conductor/graph-nodes.js';
import type { ChecklistItem } from '../../release-loop/checklist.js';

test('board snapshot is round-local and invalidated by database, WAL, legacy import, or an unknown database revision', () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-board-revision-'));
  const release = join(root, 'release');
  const db = join(release, 'features.sqlite');
  mkdirSync(join(release, '1.2.3'), { recursive: true });
  writeFileSync(db, 'one');
  let reads = 0;
  let title = 'planned';
  const load = () => ({ version: '1.2.3', released: '', dev: '', history: [], items: [{ id: 'C1', title, status: 'yellow', updatedAt: '', updatedBy: '' } as ChecklistItem] });
  const counted: typeof load = () => { reads++; return load(); };
  try {
    const board = roundBoardReader('1.2.3', root, counted);
    expect(board()[0]?.title).toBe('planned');
    expect(board()[0]?.title).toBe('planned');
    expect(reads).toBe(1);
    title = 'changed before signing';
    writeFileSync(`${db}-wal`, 'new transaction');
    expect(board()[0]?.title).toBe(title);
    expect(reads).toBe(2);
    writeFileSync(join(release, '1.2.3', 'checklist.json'), '{}');
    board();
    expect(reads).toBe(3);
    rmSync(db);
    board(); board();
    expect(reads).toBe(5);
    writeFileSync(db, 'replacement');
    board(); board();
    expect(reads).toBe(6);
    roundBoardReader('1.2.3', root, counted)();
    expect(reads).toBe(7);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a board changed while it is read is reloaded on the next request', () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-board-race-'));
  const db = join(root, 'release', 'features.sqlite');
  mkdirSync(join(root, 'release'), { recursive: true });
  writeFileSync(db, 'old');
  let reads = 0;
  const load = () => {
    reads++;
    if (reads === 1) writeFileSync(`${db}-wal`, 'changed during read');
    return { version: '1.2.3', released: '', dev: '', history: [], items: [] };
  };
  try {
    const board = roundBoardReader('1.2.3', root, load);
    board(); board(); board();
    expect(reads).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('indexed board reads load once per revision and return rows without walking the board', () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-board-index-'));
  const db = join(root, 'release', 'features.sqlite');
  mkdirSync(join(root, 'release'), { recursive: true });
  writeFileSync(db, 'old');
  let loads = 0;
  const load = () => {
    loads++;
    return { version: '1.2.3', released: '', dev: '', history: [], items: [
      { id: 'A', title: loads === 1 ? 'old' : 'new', status: 'yellow', updatedAt: '', updatedBy: '' },
      { id: 'B', title: 'other', status: 'yellow', updatedAt: '', updatedBy: '' },
    ] as ChecklistItem[] };
  };
  try {
    const index = roundBoardIndex('1.2.3', root, load);
    expect(index.row('A')?.title).toBe('old');
    expect(index.row('B')?.title).toBe('other');
    expect(index.all()).toHaveLength(2);
    expect(loads).toBe(1);
    writeFileSync(`${db}-wal`, 'new transaction');
    expect(index.row('A')?.title).toBe('new');
    expect(loads).toBe(2);
    expect(index.stats()).toEqual({ wholeReads: 2, rowReads: 3, revisions: 2 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('conductor ledger is read once and an unknown or changed revision is never reused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'judge-conductor-'));
  const path = join(dir, 'ledger.json');
  let reads = 0;
  const load: typeof readLedger = () => { reads++; return { goals: {}, batches: {}, pregates: {}, hostHolds: {}, operatorHostHolds: {}, hostHoldCounts: {} } as ReturnType<typeof readLedger>; };
  try {
    writeFileSync(path, '{}');
    const read = roundConductorReader(dir, load);
    read(); read(); expect(reads).toBe(1);
    writeFileSync(path, '{"goals":{}}');
    read(); read(); expect(reads).toBe(2);
    rmSync(path); read(); read(); expect(reads).toBe(4);
    writeFileSync(path, '{}'); mkdirSync(join(dir, 'moved'));
    read(); read(); expect(reads).toBe(6);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
