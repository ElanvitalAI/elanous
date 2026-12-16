import { strict as assert } from 'node:assert';
import { appendBatchKpi } from '../../../land-graph/finisher-kpi.js';
import { readFinisherConcurrency, setFinisherConcurrency, sweepFinisherKnobs } from '../../../land-graph/finisher-knob.js';
import { knobPath, loadElanLedgerPolicy, readKnobs, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { gateStageSlots } from '../../../kit/stage-slots/knob.js';
import { liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-KNOB-SET-VERIFY-REVERT-PROOF', title: 'Finisher verifies its own knob',
  async run(ctx) {
    const root = ctx.universeRoot; const policy = loadElanLedgerPolicy();
    const path = knobPath(root, 'GUARDIAN', policy);
    let now = new Date('2026-12-15T00:00:00Z');
    for (let i = 0; i < 2; i++) {
      const row = setFinisherConcurrency(root, 6, 'ineffective increase', now, { afterMin: 60, revertIf: 'finisher_batch_done_per_h <= 6' });
      assert.equal(row.from, 3);
      now = new Date(row.verify_at);
      const foreign = gateStageSlots({ snapshot: { at: now.toISOString(), line: 'test', stages: {} } as never, policy: liveStageSlotsPolicy(), ledger: readKnobs(path), elan: 'GUARDIAN', parent: 'OP', now, elanPolicy: policy });
      assert.equal(foreign.rows.length, 0);
      appendBatchKpi(root, { at: now.toISOString(), done: 6, busy: 0, refreshBusy: 0 });
      sweepFinisherKnobs(root, now);
      assert.equal(readFinisherConcurrency(root), 3);
      now = new Date(now.getTime() + 60_000);
    }
    assert.deepEqual(readKnobs(path).map(r => r.status), ['applied', 'reverted', 'applied', 'reverted', 'frozen']);
    assert.equal(readRx(rxPath(root, 'default', { elan: 'GUARDIAN' }, policy)).length, 1);
    ctx.recorder.event('knob-verify-revert', { result: 'frozen', value: readFinisherConcurrency(root) });
    return { ok: true };
  },
}];
