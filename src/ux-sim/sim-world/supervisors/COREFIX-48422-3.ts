import { selfBreachTick, type SelfBreachPolicy } from '../../../kit/elan-organ/self-breach-act.js';
import type { SimWorldScenario } from '../types.js';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48422-3', title: 'an unmeasured foreign actor never pulls or reports train levers',
  async run(ctx) {
    const policy: SelfBreachPolicy = { actors: { OTHER: { kpi: 'other_kpi', levers: [{ lever: 'other-lever', authority: 'other', settleMin: 1 }], escalate: ['TC'] } } };
    let calls = 0;
    const result = selfBreachTick({ stateRoot: ctx.universeRoot, actor: 'OTHER', now: new Date('2026-12-18T06:40:00Z'),
      flow: { kpi: 'other_kpi', dir: 'at_least', value: null, target: 1, held: 'upstream:land' }, policy,
      authority: () => ({ owner: 'OTHER', perHourMax: 1 }), levers: { 'other-lever': { pull: () => { calls++; return { ok: true, why: 'pulled' }; } } } });
    ctx.recorder.event('corefix.foreign', { result, calls });
    return calls || result.pulled.length || result.skipped.length ? { ok: false, diff: `foreign actor acted or recorded skips: ${JSON.stringify(result)}` } : { ok: true };
  },
}];
