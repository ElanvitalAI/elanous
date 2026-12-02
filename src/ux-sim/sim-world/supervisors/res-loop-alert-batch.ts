// SIM-WORLD supervisors · RES-LOOP-ALERT-BATCH:
// Verifies immediate first RED & P0 bypass, 30-minute repeat buffering, durable reload, and single digest flush.
import { join } from 'node:path';
import {
  createEmptyResAlertBatchState,
  flushExpiredResAlertBatches,
  ingestResLoopRedAlert,
  loadResAlertBatchState,
  loadResLoopAlertBatchPolicy,
  saveResAlertBatchState,
} from '../../../res-graphs/alert-batch.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadResLoopAlertBatchPolicy();
  const statePath = join(ctx.universeRoot, `res-batch-s${ctx.seed}.json`);
  const t0 = 1_800_000_000_000 + ctx.seed * 60_000;

  let state = createEmptyResAlertBatchState(policy);
  const first = ingestResLoopRedAlert(
    state,
    {
      loopId: 'review-chain',
      alertKey: `red-key-${ctx.seed}`,
      priority: 'P1',
      summary: 'initial failure',
      ref: `pr:${41000 + ctx.seed}`,
      atMs: t0,
    },
    { policy },
  );
  state = first.nextState;

  const rep1 = ingestResLoopRedAlert(
    state,
    {
      loopId: 'review-chain',
      alertKey: `red-key-${ctx.seed}`,
      priority: 'P1',
      summary: 'repeat 1',
      atMs: t0 + 300_000,
    },
    { policy },
  );
  state = rep1.nextState;

  const rep2 = ingestResLoopRedAlert(
    state,
    {
      loopId: 'review-chain',
      alertKey: `red-key-${ctx.seed}`,
      priority: 'P1',
      summary: 'repeat 2',
      atMs: t0 + 600_000,
    },
    { policy },
  );
  state = rep2.nextState;

  saveResAlertBatchState(statePath, state);
  state = loadResAlertBatchState(statePath, policy);

  const p0 = ingestResLoopRedAlert(
    state,
    {
      loopId: 'a88',
      alertKey: `p0-key-${ctx.seed}`,
      priority: 'P0',
      summary: 'critical outage',
      atMs: t0 + 700_000,
    },
    { policy },
  );
  state = p0.nextState;

  const flushed = flushExpiredResAlertBatches(state, t0 + policy.batchWindowMs, { policy });

  const obs = {
    firstAction: `${first.action}:${first.reason}`,
    rep1Action: rep1.action,
    rep2Suppressed: rep2.suppressedCount,
    p0Action: `${p0.action}:${p0.reason}`,
    flushedItems: flushed.items.length,
    flushedRepeats: flushed.totalSuppressedRepeats,
    windowMinutes: flushed.windowMinutes,
  };
  ctx.recorder.event('sup:res-loop-alert-batch', obs);

  const want = {
    firstAction: 'emit_immediate:first_occurrence',
    rep1Action: 'buffered_repeat',
    rep2Suppressed: 2,
    p0Action: 'emit_immediate:p0_bypass',
    flushedItems: 1,
    flushedRepeats: 2,
    windowMinutes: 30,
  };

  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'res-loop-alert-batch-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-RES-LOOP-ALERT-BATCH',
    title:
      'RES loop alert batching emits first RED and P0 immediately, buffers repeats within 30m, and flushes one consolidated digest',
    run: runScene,
  },
];
