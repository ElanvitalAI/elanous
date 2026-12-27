import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { sampleTick } from './GOAL-STAGE-CAPACITY-HANDS-TARGET-2259-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REPAIR-48249-PROOF',
  title: 'Persisted capacity respects missing headcount, clear retries and unknown dispositions',
  async run(ctx) {
    const partial = sampleTick(join(ctx.universeRoot, 'partial'), 2, 30, true);
    const clear = sampleTick(join(ctx.universeRoot, 'clear'), 0, 8);
    const legacy = sampleTick(join(ctx.universeRoot, 'legacy'), null, 60);
    const actual = {
      staffing: partial.stages.filter(s => s.id === 'hands' || s.id === 'supply').map(s => [s.target, s.below, s.red]),
      ceiling: partial.aux.hands_expansion_ceiling, demand: partial.aux.hands_demand,
      verdict: partial.verdict.state, front: partial.verdict.front, unknown: partial.verdict.unmeasured,
      requests: partial.requests.filter(q => q.stage === 'hands' || q.stage === 'supply'),
      output: clear.stages.filter(s => s.id === 'impl' || s.id === 'pregate').map(s => [s.value, s.target, s.below, s.red]),
      review: clear.stages.find(s => s.id === 'review')?.target,
      failure: legacy.aux.review_failure_rate, rework: legacy.aux.review_rework_rate,
    };
    const expected = {
      staffing: [[null, null, null], [null, null, null]], ceiling: null, demand: null,
      verdict: 'held', front: null, unknown: ['supply', 'hands', 'pregate', 'judge', 'rail-install'], requests: [],
      // Missing hand-output and landing samples keep demand unmeasured; the policy's independent 0.85 landing share makes impl 8 / 0.85 = 9.4.
      output: [[8, 9.4, true, true], [8, 8, false, null]], review: 16, failure: 0.5, rework: null,
    };
    ctx.recorder.event('capacity-ledger', { actual, expected });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true }
      : { ok: false, reason: 'persisted stage decisions', diff: JSON.stringify({ actual, expected }) };
  },
}];
