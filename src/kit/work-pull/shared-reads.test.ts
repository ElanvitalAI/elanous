import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLatestWorkNextCompletion } from '../../seat/codex-hand-launch.js';
import { pullLedgerPath, readPulls } from '../../steward/space/sources.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, listChecklist, swapOwnerIf } from '../../release-loop/checklist.js';
import type { BoardCell, WorkNextDeps } from '../../steward/space/work-next.js';
import { workNextAcrossBoards } from './board-walk.js';
import { liveWorkNextContext } from './board-walk-live.js';
import { loadPullPolicy } from './index.js';

test('the last two hours of pulls are read from the tail of a ledger larger than the read window', () => {
  const root = mkdtempSync(join(tmpdir(), 'pulls-'));
  try {
    const path = pullLedgerPath(root); mkdirSync(join(root, 'steward'), { recursive: true });
    const now = Date.parse('2026-12-22T08:00:00Z');
    const old = JSON.stringify({ at: '2026-12-20T00:00:00Z', seat: 'HAND-01', outcome: 'empty', pad: 'x'.repeat(4000) }) + '\n';
    writeFileSync(path, old.repeat(5000)); // 20 MB
    appendFileSync(path, JSON.stringify({ at: '2026-12-22T07:30:00Z', seat: 'HAND-02', outcome: 'claimed' }) + '\n');
    expect(readPulls(root, now)).toEqual({ 'HAND-02': Date.parse('2026-12-22T07:30:00Z') });
    expect(readLatestWorkNextCompletion(path, 'hand-02', now - 3_600_000)).toMatchObject({ outcome: 'claimed', exitCode: 0 });
    expect(readLatestWorkNextCompletion(path, 'hand-01', now - 3_600_000)).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('one pull reads the receipts once for both the wait facts and the park facts', () => {
  let reads = 0;
  const ctx = liveWorkNextContext(Date.now(), { readOpenPrs: () => [], receipts: () => { reads++; return []; }, verdicts: () => [] });
  expect(ctx.waitFacts()?.receipts).toEqual([]);
  ctx.parkFacts();
  expect(reads).toBe(1);
});

test('two hands that ranked the same cell from the same shared facts: one gets it, the other does not', () => {
  const root = mkdtempSync(join(tmpdir(), 'one-cell-'));
  setElanousConfigDir(root);
  try {
    addItem('9.9.9', { id: 'ONE-CELL', title: 'one cell', priority: 'P1', doneCriterion: 'tests pass' });
    // Both hands hold the same up-to-60-second-old view: the board as it was before either claimed, and the same waiting facts.
    const old = structuredClone(listChecklist('9.9.9').items) as readonly BoardCell[];
    const deps: WorkNextDeps = {
      now: () => Date.now(), version: '9.9.9', versionReason: 'explicit', cells: () => old, waitOf: () => null,
      scopeOf: () => 'OP', lastActiveMs: () => Date.now(), policy: loadPullPolicy, record: () => {},
      swap: (id, input) => swapOwnerIf('9.9.9', id, input),
    };
    const pull = (seat: string) => workNextAcrossBoards(seat, { versions: ['9.9.9'], depsFor: () => deps });
    const [first, second] = [pull('HAND-11'), pull('HAND-12')];
    expect(first).toMatchObject({ code: 0, cell: { id: 'ONE-CELL' } });
    expect(second.code).not.toBe(0);
    expect(listChecklist('9.9.9').items.find((i) => i.id === 'ONE-CELL')?.owner).toBe('HAND-11');
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});
