// GOAL-LAND-REPAIR-51301-PROOF — brain-door repair, main-red pinning, and same-head landing.
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 51301;
const OLD_HEAD = '900b88ef822652b3e221322eeadc21d9031346ed';
const REPAIRED_HEAD = '958636b8674ea37fdff17059c5c8ebce1a8569dd';
const FILES = [
  'src/kit/brain-door/door.test.ts',
  'src/kit/brain-door/door.ts',
  'src/kit/brain-door/ledger.ts',
  'src/kit/brain-door/live.ts',
  'src/kit/brain-door/probe.ts',
  'src/resource-ledger/resource-observation.ts',
];

const pr = (head: string): PrInfo => ({
  number: PR, head, base: 'main', draft: false, state: 'OPEN', title: 'Repair brain-door login-scoped quota holds', author: 'fixture', files: FILES,
});

const receipt = (head: string, red?: Receipt['red']): Receipt => ({
  dir: `/r/${PR}-${head.slice(0, 12)}`, rawDir: `/raw/${PR}`, head, host: 'fixture', focused: ['src/kit/brain-door/door.test.ts'], focusedExit: 0,
  ...(red ? { red } : {}),
});

async function redTick(ctx: Parameters<SimWorldScenario['run']>[0], name: string, red: NonNullable<Receipt['red']>) {
  const stateRoot = join(ctx.universeRoot, name);
  mkdirSync(stateRoot, { recursive: true });
  let lands = 0;
  const deps: LandDeps = {
    stateRoot, now: () => new Date('2026-12-28T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
    listPrs: async () => [pr(REPAIRED_HEAD)], prNow: async () => pr(REPAIRED_HEAD), receipt: () => receipt(REPAIRED_HEAD, red),
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    land: async () => { lands += 1; return { rc: 0, text: 'merged' }; }, post: () => {}, record: () => {},
  };
  const result = await tickLand(deps);
  return { decision: result.decisions.find(d => d.pr === PR), lands };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51301-PROOF',
  title: 'PR #51301 pins main conflicts and red receipts, then lands once on a same-head green receipt',
  async run(ctx) {
    const conflict = await redTick(ctx, 'merge-main-conflict', { failed: [{ name: 'merge-main', exit: 1 }] });
    const red = await redTick(ctx, 'changed-tsc-red', { failed: [{ name: 'changed-tsc', exit: 1 }] });
    if (conflict.decision?.cls !== 'merge-conflict' || conflict.lands !== 0 || red.decision?.cls !== 'pregate-red' || red.lands !== 0) {
      return simWorldFailure(JSON.stringify({ conflict, red }), 'main conflicts and pregate red must remain pinned');
    }

    const world = new LandWorld(ctx.seed, {}, 1, 'live');
    try {
      world.add({ number: PR, head: REPAIRED_HEAD, receiptHead: OLD_HEAD, files: FILES });
      await world.tick();
      if (world.lastClass(PR) !== 'stale-head' || world.merges.size !== 0) return simWorldFailure('the old receipt was admitted for the repaired head');
      world.prs.get(PR)!.receiptHead = REPAIRED_HEAD;
      await world.tick();
      await world.tick();
      if (world.merges.get(PR) !== 1 || world.violations.length > 0) {
        return simWorldFailure(JSON.stringify({ merges: [...world.merges], violations: world.violations }), 'same-head green must land once across repeated ticks');
      }
      ctx.recorder.event('land.repair.51301.proof', {
        pr: PR, repairedHead: REPAIRED_HEAD, oldHead: OLD_HEAD, conflict: conflict.decision?.cls, red: red.decision?.cls,
        mergeCount: world.merges.get(PR), sameHead: true,
      });
      return { ok: true };
    } finally {
      world.dispose();
      rmSync(join(ctx.universeRoot, 'merge-main-conflict'), { recursive: true, force: true });
      rmSync(join(ctx.universeRoot, 'changed-tsc-red'), { recursive: true, force: true });
    }
  },
}];
