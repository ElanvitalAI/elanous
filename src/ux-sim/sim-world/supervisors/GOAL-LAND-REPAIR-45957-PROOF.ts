import { equal } from 'node:assert/strict';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45957-PROOF',
  title: 'The landing tick rejudges the OP claim repair on its new head',
  async run({ universeRoot, recorder }) {
    const before = '198ba988f64cf79a42895096dd421e7e74ec2523';
    const repaired = 'b'.repeat(40);
    const pr: PrInfo = { number: 45957, head: before, base: 'main', draft: false, state: 'OPEN',
      title: 'Allow concurrent OP claims', author: 'fixture', files: ['src/steward/space/work-next.ts'] };
    const green: Receipt = { dir: universeRoot, rawDir: universeRoot, head: repaired, host: 'fixture',
      focused: ['src/seat/seat-assign-wip1.test.ts'], focusedExit: 0 };
    let receipt: Receipt | null = { ...green, head: before, red: { failed: [{ name: 'rules-contract', exit: 1 }] } };
    const deps: LandDeps = {
      stateRoot: universeRoot, now: () => new Date('2026-12-13T04:00:00Z'), mode: 'shadow', slots: 1,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (_, head) => receipt?.head === head ? receipt : null, olderReceiptHead: () => receipt?.head ?? null,
      focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { throw new Error('The simulation must never land a real PR'); },
      post: () => {}, record: () => {},
    };
    const red = (await tickLand(deps)).decisions[0];
    equal(red?.cls, 'pregate-red');
    pr.head = repaired;
    const stale = (await tickLand(deps)).decisions[0];
    equal(stale?.cls, 'stale-head');
    receipt = green;
    const admitted = (await tickLand(deps)).decisions[0];
    equal(admitted?.action, 'land');
    recorder.event('land.repair.admission', { prior: red?.cls, stale: stale?.cls, repaired: admitted?.action });
    return { ok: true };
  },
}];
