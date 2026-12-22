// WORK-NEXT-LIGHT: what one pull asks many times is read or folded once, and still follows a change.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { activeLease, type CellWriterLease } from '../../nexus/cell-writer-lease.js';
import { featureContext, loadFeatureMapPolicy, type FeatureMapDeps, type OpenPrRow } from '../feature-map/index.js';
import { ledgerPath, readLedgerWindow } from '../gh-governor/index.js';

const pr = (number: number): OpenPrRow => ({ number, title: `PR ${number}`, author: 'a', head: 'a'.repeat(40), files: ['src/a.ts'], body: `칸: CELL-${number}\n` });

test('the features of all open PRs are built once per walk, and again when the PR list changes', () => {
  let asked = 0;
  let rows = [pr(1), pr(2), pr(3)];
  const deps: FeatureMapDeps = { openPrs: () => rows, cell: () => { asked += 1; return null; }, stage: () => 'review', policy: loadFeatureMapPolicy() };
  const first = featureContext(1, deps, [2]);
  expect(first?.overlaps.map(p => p.b.pr)).toEqual([2]);
  expect(featureContext(2, deps, [3])?.overlaps.map(p => p.b.pr)).toEqual([3]);
  expect(asked).toBe(rows.length);
  rows = [pr(1), pr(4)];
  expect(featureContext(1, deps, [2, 4])?.overlaps.map(p => p.b.pr)).toEqual([4]);
});

test('a lease appended to the same row list is seen by the next question', () => {
  const at = '2026-12-22T01:00:00.000Z';
  const lease = (cell: string, seat: string): CellWriterLease =>
    ({ cell, version: '0.4.24', seat, worktree: `/w/${seat}`, head: 'h', startedAt: at, endedAt: null, lastReceiptAt: at, lastReceipt: null });
  const rows = [lease('A', 'HAND-01')];
  const now = Date.parse(at);
  expect(activeLease(rows, '0.4.24', 'A', now)?.seat).toBe('HAND-01');
  expect(activeLease(rows, '0.4.24', 'B', now)).toBeUndefined();
  rows.push(lease('B', 'HAND-02'));
  expect(activeLease(rows, '0.4.24', 'B', now)?.seat).toBe('HAND-02');
});

test('the last-hour read of a long day file returns the same rows as the whole file', () => {
  const root = mkdtempSync(join(tmpdir(), 'gh-window-'));
  try {
    const start = Date.parse('2026-12-22T01:00:00.000Z');
    const path = ledgerPath(root, start);
    mkdirSync(dirname(path), { recursive: true });
    const rows = Array.from({ length: 20_000 }, (_, i) => ({ t: start + i * 1000, s: 'HAND-01', a: 'x'.repeat(100), l: 'pr list', k: 'graphql', o: i % 7 ? 'ok' : 'budget', c: 1 }));
    // concurrent writers: a row may land a little after a younger one
    [rows[19_000], rows[19_010]] = [rows[19_010]!, rows[19_000]!];
    writeFileSync(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n{"t":17');
    const to = rows.at(-1)!.t;
    for (const back of [1, 1001, 9000, 30_000]) {
      const from = to - back * 1000;
      expect(readLedgerWindow(root, from, to).map(r => r.t)).toEqual(rows.filter(r => r.t >= from && r.t <= to).map(r => r.t));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
