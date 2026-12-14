import { decide, type Facts } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as split } from './hot-split-sim-world-supervisors.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45796-PROOF',
  title: 'The supervisors split requires a ready head and a matching green receipt',
  async run(ctx) {
    const pack = await split[0]!.run(ctx);
    if (!pack.ok) return pack;

    const head = 'b'.repeat(40);
    const oldHead = '000c86fdafb30b777054706fca669d636e3a7277';
    const receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/hot-split-sim-world-supervisors.test.ts'],
    };
    const facts: Facts = {
      pr: {
        number: 45796, head, base: 'main', draft: false, state: 'OPEN', title: 'Split supervisors world registry',
        author: 'fixture', files: ['src/ux-sim/worlds/sim-world-supervisors.yaml'],
      },
      receipt, olderReceiptHead: null, focused: { pass: 1, fail: 0 },
      hold: null, security: [], landedBefore: false,
    };
    const outcomes = {
      green: decide(facts).action,
      draft: decide({ ...facts, pr: { ...facts.pr, draft: true } }).action,
      stale: decide({ ...facts, receipt: { ...receipt, head: oldHead }, olderReceiptHead: oldHead }).cls,
      red: decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'rules', exit: 1 }] } } }).cls,
      conflict: decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } } }).cls,
    };
    ctx.recorder.event('land.repair.admission', outcomes);
    return outcomes.green === 'land' && outcomes.draft === 'skip' && outcomes.stale === 'stale-head'
      && outcomes.red === 'pregate-red' && outcomes.conflict === 'merge-conflict'
      ? { ok: true }
      : { ok: false, reason: 'Unexpected landing decision', diff: JSON.stringify(outcomes) };
  },
}];
