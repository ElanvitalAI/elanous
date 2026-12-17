// IMPLEMENT-FLEET-PROPOSAL-CLOSE r2 core (scene proposal-already-queued-finisher): a refresh/rebuild of an unmerged parent's fleet
// proposal that the tick already reserved in book.pending and submitted to the finisher desk never runs at the worker entry
// (`elanous land graph finish-batch` → admitFinishBatch), while an ordinary reserved car still runs.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FinishCand } from '../land-graph/finisher.js';
import type { PrInfo } from '../land-graph/land-graph.js';
import { admitFinishBatch } from './land-graph-cli.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const pr = (number: number, title: string, base: string, head: string): PrInfo =>
  ({ number, head, base, draft: false, state: 'OPEN', title, author: 'x', files: [], headRef: `b-${number}` });

test('finish-batch worker refuses an already-queued fleet proposal refresh/rebuild and keeps ordinary cars', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'finish-batch-proposal-'));
  dirs.push(stateRoot);
  const proposalOnParent = pr(46130, 'Fleet proposal for #46052', 'hand/parent-46052', 'a'.repeat(40));
  // a proposal already on main (auto-retarget · base read failed): the title alone still names it a proposal.
  const proposalOnMain = pr(46131, 'Fleet proposal for #46053', 'main', 'b'.repeat(40));
  const ordinary = pr(46200, 'feat: ordinary car', 'main', 'c'.repeat(40));
  const pending: FinishCand[] = [
    { pr: proposalOnParent, kind: 'refresh' },
    { pr: proposalOnMain, kind: 'rebuild' },
    { pr: ordinary, kind: 'refresh' },
  ];
  const live = new Map([proposalOnParent, proposalOnMain, ordinary].map(p => [p.number, p]));
  const asked: number[] = [];
  const batch = await admitFinishBatch(
    { stateRoot, prNow: async n => { asked.push(n); return live.get(n) ?? null; } },
    { pending },
    pending,
  );
  expect(batch.map(c => [c.pr.number, c.kind])).toEqual([[46200, 'refresh']]);
  // the proposals are refused before any live read, so no head-moving work is even prepared for them
  expect(asked).toEqual([46200]);
});

test('finish-batch worker refuses a car whose live title became a fleet proposal after reservation', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'finish-batch-proposal-'));
  dirs.push(stateRoot);
  const snap = pr(46300, 'wip', 'hand/parent-46052', 'd'.repeat(40));
  const batch = await admitFinishBatch(
    { stateRoot, prNow: async () => ({ ...snap, title: 'fleet proposal for #46052' }) },
    { pending: [{ pr: snap, kind: 'refresh' }] },
    [{ pr: snap, kind: 'refresh' }],
  );
  expect(batch).toEqual([]);
});
