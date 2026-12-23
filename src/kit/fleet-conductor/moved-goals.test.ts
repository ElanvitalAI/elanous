// Done-when: A goal gets its next body from one run only · a holder that died gives it back · a ledger read before the move takes the moved goal in, also when the goal is moved again.
// Done-when: A goal of a batch that never started it is told from one that ended.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BatchRow, GoalRow, Ledger } from './graph-nodes.js';
import { claimedElsewhere, claimGoal, foldMoved, noteMoved, releaseGoal } from './moved-goals.js';
import { readBatchOutcome, readBatchScript } from './batch-read.js';
import { neverStarted } from './spot-move.js';
import { NOT_STARTED } from '../../worker/spot-checkpoint.js';

const goal = (batch: string, status = 'placed') => ({ id: 'G', batch, status }) as unknown as GoalRow, batch = (id: string) => ({ id, goals: ['G'], state: 'placed' }) as unknown as BatchRow;
const ledger = (b: string, status?: string): Ledger => ({ goals: { G: goal(b, status) }, batches: { [b]: batch(b) }, pregates: {} }) as unknown as Ledger;

test('one run gives a goal its next body', () => {
  const dir = mkdtempSync(join(tmpdir(), 'moved-')), a = { dir, runId: 'move' }, b = { dir, runId: 'round' };
  try {
    expect(claimGoal(a, 'G', 'b1', 'spot')).toBe(true); expect(claimGoal(a, 'G', 'b1', 'spot')).toBe(true);
    expect(claimGoal(b, 'G', 'b1', 'spot')).toBe(false); expect(claimedElsewhere(b, 'G', 'b1')).toBe(true); expect(claimedElsewhere(a, 'G', 'b1')).toBe(false);
    releaseGoal(b, 'G', 'b1'); expect(claimedElsewhere(b, 'G', 'b1')).toBe(true);   // not its own
    releaseGoal(a, 'G', 'b1'); expect(claimGoal(b, 'G', 'b1', 'spot')).toBe(true); releaseGoal(b, 'G', 'b1');
    expect(claimGoal(a, 'G', 'b1', 'spot')).toBe(true);
    const file = join(dir, 'moved', readdirSync(join(dir, 'moved'))[0]!); writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), pid: 2 ** 30 }));   // 출처: above every process number, so nobody has it
    expect(claimGoal(b, 'G', 'b1', 'spot')).toBe(true);
    noteMoved(b, 'G', 'b1', goal('b2'), batch('b2'));
    expect(claimGoal(a, 'G', 'b1', 'spot')).toBe(false);   // it has its next body
    for (const status of ['placed', 'verified']) {
      const l = foldMoved(dir, ledger('b1', status)); expect([l.goals.G!.batch, l.goals.G!.status, l.batches.b1!.state, l.batches.b2!.state]).toEqual(['b2', 'placed', 'lost', 'placed']);
    }
    expect(claimGoal(a, 'G', 'b2', 'next')).toBe(true); noteMoved(a, 'G', 'b2', goal('b3'), batch('b3'));
    expect(foldMoved(dir, foldMoved(dir, ledger('b1'))).goals.G!.batch).toBe('b3');
    expect(foldMoved(dir, ledger('b9')).goals.G!.batch).toBe('b9');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a run that dies while it starts the new body', () => {
  const dir = mkdtempSync(join(tmpdir(), 'moved-')), a = { dir, runId: 'move' }, b = { dir, runId: 'round' }, later = Date.now() + 121_000;   // 출처: one second past the two minutes a start may take
  try {
    claimGoal(a, 'G', 'b1', 'next'); noteMoved(a, 'G', 'b1', goal('b2'), batch('b2'), true);
    expect(claimedElsewhere(a, 'G', 'b1')).toBe(false); expect(claimGoal(b, 'G', 'b1', 'other')).toBe(false);
    expect(foldMoved(dir, ledger('b1'), later).goals.G!.batch).toBe('b1');   // its run lives: it says itself how the start went
    const file = join(dir, 'moved', readdirSync(join(dir, 'moved'))[0]!); writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), pid: 2 ** 30 }));   // 출처: above every process number, so nobody has it
    expect(claimGoal(b, 'G', 'b1', 'other')).toBe(false); expect(claimedElsewhere(b, 'G', 'b1')).toBe(true);   // nobody starts a second body
    expect(foldMoved(dir, ledger('b1')).goals.G!.batch).toBe('b1');
    const l = foldMoved(dir, ledger('b1', 'verified'), later); expect([l.goals.G!.batch, l.goals.G!.status, l.batches.b1!.state, l.batches.b2!.state]).toEqual(['b2', 'placed', 'lost', 'placed']);
    claimGoal(a, 'G', 'b2', 'next'); noteMoved(a, 'G', 'b2', goal('b3'), batch('b3'), true); releaseGoal(a, 'G', 'b2'); expect(claimedElsewhere(b, 'G', 'b2')).toBe(false);   // the start failed
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a server that never got the batch says so', () => {
  const home = mkdtempSync(join(tmpdir(), 'moved-')), ask = () => readBatchOutcome(spawnSync('bash', ['-c', readBatchScript('~/work/b2', 'b2')], { encoding: 'utf8', env: { ...process.env, HOME: home } }));
  try {
    expect(ask()).toEqual({ died: 'prelaunch' });
    mkdirSync(join(home, 'work/b2'), { recursive: true }); writeFileSync(join(home, 'work/b2/batch.pid'), String(process.pid)); expect(ask()).toBeNull();
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a goal that never started', () => {
  const text = (state: string, summary: string) => `a line before\n${JSON.stringify({ envelopes: [{ id: 'G', state, summary }] })}`;
  expect(neverStarted(text('stopped', NOT_STARTED), 'G')).toBe(true);
  expect(neverStarted(text('stopped', NOT_STARTED), 'H')).toBe(false);
  expect(neverStarted(text('done', 'CHILD_RESULT G'), 'G')).toBe(false);
  expect(neverStarted({ unreachable: 'x' }, 'G')).toBe(false);
});
