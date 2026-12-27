import assert from 'node:assert/strict';
import { retryOfficeRollout, loadRetryPolicy, type RolloutPC, type RolloutRetryPort, type RolloutStage } from '../../../office-rollout/retry.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

// Synthetic predecessor adapter. Production desktop wiring is blocked on OFFICE-ELANOUS-ROLLOUT.
function fixture(ctx: SimWorldScenarioContext, pcs: RolloutPC[]) {
  let live = false;
  const calls: { pc: string; stages: readonly RolloutStage[] }[] = [];
  const saved: RolloutPC[] = [];
  const port: RolloutRetryPort = {
    async withIdleRun(_handle, work) {
      if (live) return { busy: true };
      live = true;
      try { return { value: await work(pcs) }; } finally { live = false; }
    },
    async save(pc) { saved.push(structuredClone(pc)); },
    async resume(pc, stages, receipt) {
      calls.push({ pc, stages });
      for (const stage of stages) await receipt(stage, { state: 'complete' });
    },
    observe(event, data) { ctx.recorder.event(event, data); },
  };
  return { port, calls, saved, setLive: (value: boolean) => { live = value; } };
}
const failed = (handle: string): RolloutPC => ({ handle, state: 'failed', retries: 0,
  lastReason: 'disconnected', receipts: { install: { state: 'complete' }, doctor: { state: 'failed' } } });
export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-OFFICE-ROLLOUT-RETRY-FROM-STAGE-PROOF',
    title: 'Retry two failed PCs from receipts and hand off one exhausted PC',
    async run(ctx) {
      const a = failed('fixture-a'), b = failed('fixture-b'), exhausted = failed('fixture-exhausted');
      const success = { ...failed('fixture-complete'), state: 'complete' as const };
      exhausted.retries = loadRetryPolicy().maxRetriesPerPC;
      b.receipts.doctor = { state: 'complete' };
      b.receipts.code = { state: 'failed' };
      const f = fixture(ctx, [a, b, success, exhausted]);
      const result = await retryOfficeRollout('fixture-rollout', f.port);
      assert.deepEqual(f.calls, [
        { pc: a.handle, stages: ['doctor', 'code', 'first-screen'] },
        { pc: b.handle, stages: ['code', 'first-screen'] },
      ]);
      assert.deepEqual(result, { refused: false, retried: 2,
        cards: [{ kind: 'needs-human', pcHandle: exhausted.handle, reason: 'disconnected' }] });
      assert.equal(a.state, 'complete');
      assert.equal(b.state, 'complete');
      assert.equal(f.saved[0]?.retries, 1);
      assert.deepEqual(await retryOfficeRollout('fixture-rollout', f.port), { refused: false, retried: 0,
        cards: [{ kind: 'needs-human', pcHandle: exhausted.handle, reason: 'disconnected' }] });
      return { ok: true };
    },
  },
  {
    id: 'OFFICE-ROLLOUT-RETRY-REBOOT-REDEEMED',
    title: 'L2 reboot mid-install resumes install; a redeemed code remains skipped',
    async run(ctx) {
      const pc = failed('fixture-reboot');
      pc.receipts = { install: { state: 'started' }, code: { state: 'already-redeemed' } };
      const f = fixture(ctx, [pc]);
      await retryOfficeRollout('fixture-rollout', f.port);
      assert.deepEqual(f.calls, [{ pc: pc.handle, stages: ['install', 'doctor', 'first-screen'] }]);
      assert.equal(pc.receipts.code?.state, 'already-redeemed');
      assert.equal(pc.state, 'complete');
      return { ok: true };
    },
  },
  {
    id: 'OFFICE-ROLLOUT-RETRY-LIVE-RUN',
    title: 'L2 live initial run and concurrent retry share a single claim',
    async run(ctx) {
      const pc = failed('fixture-live');
      const f = fixture(ctx, [pc]);
      f.setLive(true);
      assert.equal((await retryOfficeRollout('fixture-rollout', f.port)).refused, true);
      assert.equal(pc.retries, 0);
      assert.equal(f.calls.length, 0);
      f.setLive(false);
      const results = await Promise.all([retryOfficeRollout('fixture-rollout', f.port), retryOfficeRollout('fixture-rollout', f.port)]);
      assert.deepEqual(results.map(r => r.refused), [false, true]);
      assert.equal(f.calls.length, 1);
      return { ok: true };
    },
  },
  {
    id: 'OFFICE-ROLLOUT-RETRY-LAST-FAILURE',
    title: 'L2 final retry persists its last failure and yields a needs-human card',
    async run(ctx) {
      const pc = failed('fixture-last');
      pc.retries = loadRetryPolicy().maxRetriesPerPC - 1;
      const f = fixture(ctx, [pc]);
      f.port.resume = async (_pc, stages, receipt) => {
        assert.equal(stages[0], 'doctor');
        assert.equal(f.saved.at(-1)?.retries, loadRetryPolicy().maxRetriesPerPC);
        await receipt('doctor', { state: 'failed', reason: 'doctor-unhealthy' });
      };
      const result = await retryOfficeRollout('fixture-rollout', f.port);
      assert.deepEqual(result.cards, [{ kind: 'needs-human', pcHandle: pc.handle, reason: 'doctor-unhealthy' }]);
      assert.equal(f.saved.at(-1)?.state, 'needs-human');
      return { ok: true };
    },
  },
];
