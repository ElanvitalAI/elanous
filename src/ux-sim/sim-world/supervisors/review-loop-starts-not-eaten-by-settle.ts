import { deepStrictEqual, match } from 'node:assert/strict';
import { join } from 'node:path';
import { runReviewCeilingTick } from './review-loop-tick-ceiling.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-LOOP-STARTS-NOT-EATEN-BY-SETTLE',
  title: 'Review starts and settlements have independent budgets',
  async run(ctx) {
    const mixed = await runReviewCeilingTick(join(ctx.universeRoot, 'mixed'), {
      slots: 9, waits: 26, completed: 6, knob: 9, priority: true, details: true,
    });
    if (!mixed.actions || !mixed.starts) throw new Error('fixture did not capture actions');
    deepStrictEqual(mixed.started, 9);
    deepStrictEqual(mixed.actions.filter(a => a.startsWith('settle:')).length, 6);
    deepStrictEqual(mixed.starts.slice(0, 2), [51025, 51024]);
    deepStrictEqual(mixed.waiting, 11);
    const host = await runReviewCeilingTick(join(ctx.universeRoot, 'host'), {
      slots: 9, waits: 20, knob: 9, hostRoom: 3, details: true,
    });
    deepStrictEqual(host.started, 3);
    const full = await runReviewCeilingTick(join(ctx.universeRoot, 'full'), {
      slots: 9, waits: 20, knob: 9, full: true, details: true,
    });
    if (!full.facts) throw new Error('fixture did not capture facts');
    deepStrictEqual(full.started, 0);
    match(full.facts.join(' '), /빈 슬롯 0/);
    ctx.recorder.event('independent-budgets', { started: 9, settled: 6, hostLimited: 3, full: 0 });
    return { ok: true };
  },
}];
