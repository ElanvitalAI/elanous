// ELAN-HSC-POOL-4 — cell differentiation and reset: sequential recipe reuse and apoptosis when reset fails.
import { expect, test } from 'bun:test';
import { loadStemPolicy, planHematopoiesis, resetCell, stemRepair, type StemCell } from './index.js';

const policy = loadStemPolicy();
const now = Date.UTC(2026, 12, 8, 12, 0);
const cell = (id: string, lineage = 'stem', jobs = 0, hostClass = 'fleet'): StemCell => ({ id, lineage, host: `${hostClass}-${id}`, hostClass, jobs });
const base = { policy, cells: [] as StemCell[], jobs: [], history: [], nowMs: now, lastDemandMs: now };

test('the declared policy carries reset_on_release steps and reset_failure: terminate', () => {
  expect(policy.resetOnRelease).toEqual(['clean_worktree', 'revoke_temporary_credentials', 'record_state']);
  expect(policy.resetFailure).toBe('terminate');
});

test('sequential recipe reuse: one cell differentiates, its job releases, it takes the next recipe — no re-spawn', () => {
  const w = cell('w1');
  // tick 1 — job 1 differentiates w1
  const t1 = planHematopoiesis({ ...base, signals: { needs_merge: 1 }, cells: [w], jobs: [{ recipe: 'smart-merge', input: '1@a' }] });
  expect(t1.differentiate).toEqual([{ cellId: 'w1', recipe: 'smart-merge', input: '1@a' }]);
  expect(t1.spawn).toEqual([]);
  // the job completes and releases w1 (jobs back to 0) — the pool reuses the same cell for the next recipe
  const t2 = planHematopoiesis({ ...base, signals: { needs_merge: 1 }, cells: [w], jobs: [{ recipe: 'smart-merge', input: '2@b' }] });
  expect(t2.differentiate).toEqual([{ cellId: 'w1', recipe: 'smart-merge', input: '2@b' }]);
  expect(t2.spawn).toEqual([]); // reuse, not growth: no new cell is bought for the second job
  expect(t2.waiting).toEqual([]);
});

test('a busy cell is not reused — the job waits for its release, another cell of the lineage serves it', () => {
  const busy = cell('w1', 'stem', 1);
  const waiting = planHematopoiesis({ ...base, signals: { needs_merge: 1 }, cells: [busy], jobs: [{ recipe: 'smart-merge', input: '1@a' }] });
  expect(waiting.differentiate).toEqual([]);
  expect(waiting.waiting).toEqual([{ recipe: 'smart-merge', input: '1@a' }]);
  const second = planHematopoiesis({ ...base, signals: { needs_merge: 2 }, cells: [busy, cell('w2')], jobs: [{ recipe: 'smart-merge', input: '1@a' }] });
  expect(second.differentiate).toEqual([{ cellId: 'w2', recipe: 'smart-merge', input: '1@a' }]);
});

test('reset succeeds → the cell is reused: all reset_on_release steps ran, outcome reused, reset ledger row', () => {
  const ran: string[] = [];
  const rows: { event: string }[] = [];
  const out = resetCell(cell('w1'), policy, (_c, step) => { ran.push(step); }, (r) => rows.push(r as { event: string }));
  return out.then((o) => {
    expect(o.outcome).toBe('reused');
    expect(ran).toEqual([...policy.resetOnRelease]);
    expect(rows.map((r) => r.event)).toEqual(['elan.stem.reset']);
  });
});

test('reset fails → apoptosis: the failing step is named, the error is reported (never swallowed), no reuse', async () => {
  const ran: string[] = [];
  const rows: { event: string }[] = [];
  const out = await resetCell(cell('w1'), policy, (_c, step) => {
    ran.push(step);
    if (step === 'revoke_temporary_credentials') throw new Error('credential revoke: clock skew 401');
  }, (r) => rows.push(r as { event: string }));
  expect(out.outcome).toBe('apoptosis');
  expect(out.failedStep).toBe('revoke_temporary_credentials');
  expect(out.error).toContain('clock skew 401');
  expect(ran).toEqual(['clean_worktree', 'revoke_temporary_credentials']); // later steps never run
  expect(rows.map((r) => r.event)).toEqual(['elan.stem.apoptosis']);
  // an apoptosed cell is gone: the next plan over a pool without it has no warm cell for the job
  const t = planHematopoiesis({ ...base, signals: { needs_merge: 1 }, cells: [], jobs: [{ recipe: 'smart-merge', input: '1@a' }] });
  expect(t.differentiate).toEqual([]);
});

test('stemRepair: a released cell can take the next PR (sequential reuse) through the repair edge', async () => {
  const rows: { event: string }[] = [];
  let warm: StemCell[] = [cell('w1')];
  const repair = stemRepair(async () => { throw new Error('cold path'); }, {
    body: 'stem', policy: () => policy, cells: () => warm, execPath: async (cell, car) => ({ outcome: 'merged', detail: cell.id + '/' + car.pr }),
    ledger: (r) => rows.push(r as { event: string }), now: () => now,
  });
  const out1 = await repair({ pr: 44001, head: 'a'.repeat(40) });
  expect(out1).toEqual({ outcome: 'merged', detail: 'w1/44001' });
  // w1's job released → the same warm cell serves the next PR (sequential reuse — the plan differentiates it again)
  const planRow = (rows.filter((r) => r.event === 'elan.stem.plan' && (r as { cell?: string }).cell) as { cell?: string }[]).map((r) => r.cell);
  expect(planRow).toEqual(['w1']);
  const out2 = await repair({ pr: 44002, head: 'b'.repeat(40) });
  expect(out2.outcome).toBe('merged');
  void warm;
});
