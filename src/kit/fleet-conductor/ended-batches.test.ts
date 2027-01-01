import { afterEach, beforeEach, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeFirstMove, endedDir, endedRows, moveEnded, openEnded, withEnded } from './ended-batches.js';
import type { BatchRow, GoalRow, Ledger } from './graph-nodes.js';

const NOW = new Date('2026-12-29T12:00:00.000Z'), HOUR = 3_600_000;
let dir = '', ledger = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ended-batches-')); ledger = join(dir, 'ledger.json'); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const batch = (id: string, at: string, more: Partial<BatchRow> = {}): BatchRow => ({ id, host: 'h1', goals: [`G-${id}`], at, finishedAt: at, state: 'harvested', account: null,
  outcomes: [{ goal: `G-${id}`, class: 'test-red', cause: 'test-red', reason: 'tab\tline\nend «é»' } as never], ...more });
const OLD = batch('fc-202612250100-11', '2026-12-25T01:00:00.000Z'), OLD2 = batch('fc-202612250200-12', '2026-12-25T02:00:00.000Z', { state: 'refused', goals: ['A', 'B'] });
const make = (...rows: BatchRow[]): Ledger => ({ goals: {}, batches: Object.fromEntries(rows.map(b => [b.id, structuredClone(b)])), pregates: {} }) as unknown as Ledger;
const save = (l: Ledger): void => writeFileSync(ledger, JSON.stringify(l));
const load = (): Ledger => { const l = JSON.parse(readFileSync(ledger, 'utf8')) as Ledger; openEnded(dir, l.batches); return l; };
const move = (l: Ledger, more: Partial<Parameters<typeof moveEnded>[0]> = {}): Record<string, unknown>[] => { const said: Record<string, unknown>[] = []; moveEnded({ dir, ledger, now: NOW, hours: 48, say: r => said.push(r), ...more }, l); return said; };

test('old ended rows leave the ledger, a look-up finds them as they were, a walk meets only what is left', () => {
  const young = batch('fc-202612290900-13', '2026-12-29T09:00:00.000Z'); save(make(OLD, OLD2, young));
  const before = readFileSync(ledger), l = load();
  expect(move(l)).toMatchObject([{ kind: 'batches-beside', moved: 2, left: 1, beside: 2 }]);
  save(l);
  const read = load();
  expect(Object.keys(read.batches)).toEqual([young.id]);
  expect(read.batches[OLD.id]).toEqual(OLD);
  expect(read.batches[OLD2.id]).toEqual(OLD2);
  expect(OLD.id in read.batches).toBe(true);
  expect(read.batches['fc-202612250100-99']).toBeUndefined();
  expect(read.endedAway).toMatchObject({ n: 2, goals: 3, states: { harvested: 1, refused: 1 } });
  expect(readFileSync(beforeFirstMove(dir))).toEqual(before);
});

test('what somebody may still change stays: running, waiting for, on trial, owed a comment, not settled, not told', () => {
  const at = OLD.at, l = make(batch('fc-202612250100-1', at, { state: 'placed' }), batch('fc-202612250100-2', at), batch('fc-202612250100-3', at, { versionTrial: true }),
    batch('fc-202612250100-4', at, { proposals: { x: { pr: 1 } } as never }), batch('fc-202612250100-5', at, { outcomes: [{ goal: 'G', class: 'handed-over', reason: '' } as never] }),
    batch('fc-202612250100-6', at, { outcomes: [{ goal: 'G', class: 'agent-fail', cause: 'unnamed', reason: '' } as never] }));
  l.goals['W'] = { id: 'W', status: 'verified', batch: 'fc-202612250100-2' } as GoalRow; save(l);
  expect(move(l)).toEqual([]);
  expect(Object.keys(l.batches)).toHaveLength(6);
  expect(existsSync(endedDir(dir))).toBe(false);
});

test('a row that was looked up and changed is in the ledger again, and is counted once', () => {
  save(make(OLD, OLD2)); let l = load(); move(l); save(l);
  l = load(); l.batches[OLD.id]!.outcomes![0]!.told = true;
  move(l); save(l);
  const read = load();
  expect(Object.keys(read.batches)).toEqual([OLD.id]);
  expect(read.batches[OLD.id]!.outcomes![0]!.told).toBe(true);
  expect(read.endedAway).toMatchObject({ n: 1, goals: 2 });
  // An hour later it leaves again, with the change.
  move(read, { now: new Date(+NOW + 2 * HOUR) }); save(read);
  expect(Object.keys(load().batches)).toEqual([]);
  expect(load().batches[OLD.id]!.outcomes![0]!.told).toBe(true);
  expect(endedRows(dir)).toHaveLength(2);
});

test('a process that dies between the two writes loses nothing and doubles nothing', () => {
  save(make(OLD, OLD2)); move(load());   // written beside, the ledger never saved
  let l = load();
  expect(Object.keys(l.batches)).toHaveLength(2);
  move(l); save(l); l = load();
  expect(Object.keys(l.batches)).toEqual([]);
  expect(endedRows(dir).map(b => b.id).sort()).toEqual([OLD.id, OLD2.id]);
  expect(l.endedAway!.n).toBe(2);
});

test('a write that is cut in the middle of a row takes nothing out, and the next hour is whole', () => {
  save(make(OLD, OLD2)); let l = load();
  const cut = ((path: string, text: string) => appendFileSync(path, text.slice(0, -30))) as typeof appendFileSync;
  expect(move(l, { append: cut })).toMatchObject([{ kind: 'batches-beside-failed', rows: 2 }]);
  expect(Object.keys(l.batches)).toHaveLength(2); save(l);
  l = load(); expect(move(l)).toEqual([]);   // not again within the hour
  expect(move(l, { now: new Date(+NOW + 2 * HOUR) })).toMatchObject([{ moved: 2 }]); save(l);
  expect(load().batches[OLD2.id]).toEqual(OLD2);
  expect(load().batches[OLD.id]).toEqual(OLD);
});

test('no copy of the ledger, no move', () => {
  save(make(OLD)); const l = load();
  expect(move(l, { ledger: dir })).toMatchObject([{ kind: 'batches-beside-failed' }]);
  expect(Object.keys(l.batches)).toEqual([OLD.id]);
});

test('a day that cannot be read hides only its own rows', () => {
  const other = batch('fc-202612240100-14', '2026-12-24T01:00:00.000Z'); save(make(OLD, other)); let l = load(); move(l); save(l);
  writeFileSync(join(endedDir(dir), '2026-12-25.tsv'), 'broken'); l = load();
  expect(l.batches[OLD.id]).toBeUndefined();
  expect(l.batches[other.id]).toEqual(other);
  expect(endedRows(dir).map(b => b.id)).toEqual([other.id]);
});

test('the readers that go back further ask for a time, for goals or for a word', () => {
  save(make(OLD, OLD2)); const l = load(); move(l); save(l);
  expect(endedRows(dir, { since: Date.parse('2026-12-25T01:30:00.000Z') }).map(b => b.id)).toEqual([OLD2.id]);
  expect(endedRows(dir, { goals: new Set(['B']) }).map(b => b.id)).toEqual([OLD2.id]);
  expect(endedRows(dir, { words: ['"refused"'] }).map(b => b.id)).toEqual([OLD2.id]);
  expect(Object.keys(withEnded(dir, load().batches))).toEqual([OLD.id, OLD2.id]);
  expect(endedRows(join(dir, 'none'))).toEqual([]);
});
