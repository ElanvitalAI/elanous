import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { resourcePlanRow } from '../../../kit/op-phase/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46026-PROOF',
  title: 'Gate Desk capacity policy and landing receipt admission',
  async run(ctx) {
    const plan = resourcePlanRow(ctx.universeRoot, new Date('2026-12-13T00:00:00Z'));
    const accel = plan.plans.ACCEL?.['GATE-DESK']?.scale_slots_max;
    const surge = plan.plans.SURGE?.['GATE-DESK']?.scale_slots_max;
    const head = 'a'.repeat(40);
    const facts: Facts = {
      pr: {
        number: 46026, head, title: 'Gate Desk capacity policy', base: 'main',
        state: 'OPEN', draft: false, author: 'fixture', files: ['graphs/loop-agents/gate-desk/agent.yaml'],
      },
      receipt: null, olderReceiptHead: null, focused: null, hold: null, security: [], landedBefore: false,
    };
    const receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture',
      focused: ['src/kit/op-phase/op-phase.test.ts'],
    };
    const missing = decide(facts);
    const conflict = decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } } });
    const green = decide({ ...facts, receipt, focused: { pass: 1, fail: 0 } });
    const observed = { accel, surge, missing: missing.cls, conflict: conflict.cls, green: green.action };
    ctx.recorder.event('land.repair.admission', observed);
    return accel === 27 && surge === 27 && missing.cls === 'no-receipt'
      && conflict.cls === 'merge-conflict' && green.action === 'land'
      ? { ok: true }
      : { ok: false, diff: JSON.stringify(observed) };
  },
}];
