import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as triggerHealth } from '../guardian/TRIGGER-HEALTH-OWNER.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45613-PROOF',
  title: 'Trigger Health ownership and same-head landing intake',
  async run(ctx) {
    const stage = loadLiaisonMap()?.rnr.domains.get('트리거 건강');
    if (stage?.kind !== 'stage' || stage.A.join(',') !== 'GUARDIAN' || stage.R.join(',') !== 'RUN-DOCTOR' || stage.C.join(',') !== 'TRIGGER-OWNER') {
      return { ok: false, reason: 'Trigger Health must assign GUARDIAN, RUN-DOCTOR and consult TRIGGER-OWNER', diff: JSON.stringify(stage) };
    }
    const health = await triggerHealth[0]!.run(ctx);
    if (!health.ok) return health;

    const head = '4'.repeat(40);
    const olderReceiptHead = '5'.repeat(40);
    const receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture',
      focused: ['src/ux-sim/sim-world/guardian/TRIGGER-HEALTH-OWNER.test.ts'] };
    const facts: Facts = {
      pr: { number: 45613, head, base: 'main', draft: false, state: 'OPEN', title: 'Trigger Health ownership',
        author: 'fixture', files: ['graphs/policies/liaison-map.yaml'] },
      receipt, olderReceiptHead: null, focused: { pass: 1, fail: 0 },
      hold: null, security: [], landedBefore: false,
    };
    const outcomes = {
      green: decide(facts).action,
      draft: decide({ ...facts, pr: { ...facts.pr, draft: true } }).action,
      stale: decide({ ...facts, receipt: { ...receipt, head: olderReceiptHead }, olderReceiptHead }).cls,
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
