// GOAL-LAND-REPAIR-54756-PROOF — PR #54756 keeps the recovery proof green on main and lands only with a green same-head receipt.
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as fuProofScenarios } from './GOAL-FU-MAIN-F1F05850E15C1D9EDC3A-PROOF.js';

const PR = 54756;
const RED_HEAD = 'a958b6784600587a40831b20167e605bd51deac0';
const REPAIRED_HEAD = '54756b20167e605bd51deac0aad87e121696e38c'.padEnd(40, '0');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54756-PROOF',
  title: 'PR #54756 keeps the recovery proof green on main and lands only with a green same-head receipt',
  async run(ctx) {
    // 1. Verify the PR's recovery proof still passes on origin/main's definitions (E1).
    const fuProof = await fuProofScenarios[0]!.run({
      ...ctx,
      universeRoot: join(ctx.universeRoot, 'fu-proof'),
    });
    if (!fuProof.ok) {
      return simWorldFailure(fuProof.diff ?? 'GOAL-FU-MAIN-F1F05850E15C1D9EDC3A-PROOF failed', 'merged head must stay green on main definitions');
    }

    // 2. Verify tickLand refuses conflict, stale, and red-pregate heads and admits only a green same-head receipt (C1, E1, U1).
    const pr: PrInfo = {
      number: PR,
      head: REPAIRED_HEAD,
      title: 'Recovery approval and capsule handoff proof',
      author: 'fixture',
      state: 'OPEN',
      base: 'main',
      draft: false,
      files: [
        'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-F1F05850E15C1D9EDC3A-PROOF.ts',
        'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-54756-PROOF.ts',
      ],
    };
    const greenReceipt: Receipt = {
      head: REPAIRED_HEAD,
      dir: ctx.universeRoot,
      rawDir: ctx.universeRoot,
      host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-54756-PROOF.sim.test.ts'],
    };

    const cases: Array<{ name: string; stored: Receipt; action: 'refuse' | 'land'; cls?: string }> = [
      {
        name: 'conflict',
        stored: { ...greenReceipt, red: { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' } },
        action: 'refuse',
        cls: 'merge-conflict',
      },
      {
        name: 'stale',
        stored: { ...greenReceipt, head: RED_HEAD },
        action: 'refuse',
        cls: 'stale-head',
      },
      {
        name: 'red',
        stored: { ...greenReceipt, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } },
        action: 'refuse',
        cls: 'pregate-red',
      },
      {
        name: 'green',
        stored: greenReceipt,
        action: 'land',
        cls: undefined,
      },
    ];

    for (const fixture of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-28T00:00:00Z'),
        stateRoot: join(ctx.universeRoot, fixture.name),
        mode: 'live',
        dry: true,
        slots: 1,
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: (number, wanted) => (number === PR && fixture.stored.head === wanted ? fixture.stored : null),
        olderReceiptHead: () => (fixture.stored.head === RED_HEAD ? RED_HEAD : null),
        focused: () => ({ pass: 1, fail: 0 }),
        security: () => [],
        land: async () => { throw new Error('Dry tick attempted to land'); },
        post: () => {},
        record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions[0];
      if (result.error || decision?.head !== REPAIRED_HEAD || decision.action !== fixture.action || decision?.cls !== fixture.cls) {
        return simWorldFailure(JSON.stringify({ case: fixture.name, decision, error: result.error }), `unexpected land decision for ${fixture.name}`);
      }
      ctx.recorder.event('land.repair.admission', { case: fixture.name, action: decision.action, cls: decision.cls });
    }

    // 3. Verify idempotent single landing in LandWorld once the repaired head has a same-head green receipt (U1).
    const world = new LandWorld(ctx.seed);
    try {
      const entry = world.add({ number: PR, head: REPAIRED_HEAD, receiptHead: RED_HEAD, files: pr.files });
      await world.tick();
      if (world.lastClass(entry.number) !== 'stale-head' || world.merges.size !== 0) {
        return simWorldFailure(JSON.stringify(world.ledger()), 'stale receipt head must not land');
      }
      entry.receiptHead = entry.head;
      await world.tick();
      await world.tick();
      if (world.merges.get(entry.number) !== 1 || world.violations.length !== 0) {
        return simWorldFailure(JSON.stringify(world.ledger()), 'same-head green receipt must land exactly once');
      }
    } finally {
      world.dispose();
    }

    return { ok: true, summary: 'PR #54756 recovery proof is green on main and lands once on a green same-head receipt' };
  },
}];
