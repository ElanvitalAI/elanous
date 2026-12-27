import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as repaired } from './main-types-e07882074db9-rest-remaining.js';

const id = 'GOAL-LAND-REPAIR-57495-PROOF';
const head = 'a'.repeat(40);
const oldHead = 'b'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The review-pick repair survives main and the train requires a same-head green receipt',
  async run(ctx) {
    const root = join(ctx.universeRoot, `land-repair-57495-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const world = new LandWorld(ctx.seed, {}, 1, 'live');
    try {
      const proof = repaired.find(scene => scene.id === 'MAIN-TYPES-E07882074DB9-REST-REMAINING');
      if (!proof) return simWorldFailure('The shipped casing proof is missing');
      const result = await proof.run(ctx);
      if (!result.ok) return simWorldFailure(`The shipped casing proof failed: ${result.reason ?? result.diff}`);

      const pr: PrInfo = { number: 57495, head, base: 'main', draft: false, state: 'OPEN', title: 'review-pick casing repair', author: 'fixture', files: ['src/ux-sim/sim-world/supervisors/main-types-e07882074db9-rest-remaining.ts'] };
      const green: Receipt = { dir: root, rawDir: root, head, host: 'fixture', focused: ['src/ux-sim/sim-world/supervisors/TEST-BACK-SHIPPED-PLAN-REVIEW-PICK.sim.test.ts'], focusedExit: 0 };
      let receipt: Receipt | null = green;
      let olderHead: string | null = null;
      let lands = 0;
      const landCount = (): number => lands;
      const deps = (name: string): LandDeps => ({
        stateRoot: join(root, name), now: () => new Date('2026-12-25T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt, olderReceiptHead: () => olderHead,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { lands++; return { rc: 0, text: 'merged' }; }, post: () => {}, record: () => {},
      });
      for (const [name, expected] of [['merge-main', 'merge-conflict'], ['changed-tsc', 'pregate-red']] as const) {
        receipt = { ...green, red: { failed: [{ name, exit: 1 }] } };
        const tick = await tickLand(deps(name));
        if (tick.decisions.find(d => d.pr === 57495)?.cls !== expected || landCount() !== 0) return simWorldFailure(`${name} was not pinned: ${JSON.stringify(tick.decisions)}`);
      }
      receipt = null;
      olderHead = oldHead;
      const stale = await tickLand(deps('stale'));
      if (stale.decisions.find(d => d.pr === 57495)?.cls !== 'stale-head' || landCount() !== 0) return simWorldFailure(`Stale receipt was not pinned: ${JSON.stringify(stale.decisions)}`);
      receipt = green;
      olderHead = null;
      const accepted = await tickLand(deps('accepted'));
      const row = readLedger(join(root, 'accepted')).find(r => r.pr === 57495 && r.event === 'landed');
      if (accepted.decisions.find(d => d.pr === 57495)?.action !== 'land' || row?.head !== head || landCount() !== 1) return simWorldFailure(`Same-head green receipt did not land once: ${JSON.stringify({ decisions: accepted.decisions, row, lands })}`);

      const worldPr = world.add({ number: 57495, head, receiptHead: oldHead, files: pr.files });
      await world.tick();
      if (world.lastClass(57495) !== 'stale-head' || world.merges.size !== 0) return simWorldFailure('The world accepted a stale receipt');
      worldPr.receiptHead = head;
      await world.tick();
      await world.tick();
      if (world.merges.get(57495) !== 1 || world.violations.length) return simWorldFailure(`Repeated ticks did not land exactly once: ${JSON.stringify(world.violations)}`);
      ctx.recorder.event('land.repair.57495.proof', { conflict: 'merge-conflict', red: 'pregate-red', stale: 'stale-head', landedHead: row.head, merges: lands });
      return { ok: true };
    } finally {
      world.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
