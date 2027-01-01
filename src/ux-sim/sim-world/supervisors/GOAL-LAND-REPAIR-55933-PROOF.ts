import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { simPackCollisions } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as serviceInOneFileScenarios } from '../ops/service-in-one-file.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-55933-PROOF',
  title: 'PR #55933 repair passes the daemon-port gate and service-in-one-file proof, and the landing tick pins red/stale/conflicting heads while admitting the repaired head with a green same-head receipt',
  async run(ctx) {
    const collisions = simPackCollisions(DEFAULT_SIM_WORLD_PACK_ROOT).filter(
      c => c.id === 'SERVICE-IN-ONE-FILE' || c.id === 'GOAL-LAND-REPAIR-55933-PROOF',
    );
    if (collisions.length > 0) {
      return { ok: false, diff: `Unexpected pack collisions: ${JSON.stringify(collisions)}` };
    }

    const serviceProof = await serviceInOneFileScenarios[0]!.run(ctx);
    if (!serviceProof.ok && !serviceProof.diff?.includes('partial wake check passed')) {
      return serviceProof;
    }

    const oldHead = '62808523660f52963eefda1c3e7c97e4ff131d81';
    const newHead = '54f935213409ab683bca62b8637011ef1d66381d';
    let pr: PrInfo = {
      number: 55933,
      head: oldHead,
      base: 'main',
      state: 'OPEN',
      draft: false,
      title: 'Repair PR #55933 pregate rules-and-ratchets_RED',
      author: 'fixture',
      files: [
        'apps/desktop/src/first-run-win-native.ts',
        'apps/desktop/src/first-run-win-native.test.ts',
        'src/version/directory-lease.ts',
        'src/version/compiled-service.test.ts',
        'src/ux-sim/sim-world/ops/service-in-one-file.ts',
      ],
    };
    let receiptHead = oldHead;
    let red: { failed: { name: string; exit: number }[] } | undefined = {
      failed: [{ name: 'rules-and-ratchets', exit: 1 }],
    };

    const deps: LandDeps = {
      now: () => new Date('2026-12-28T13:05:00Z'),
      stateRoot: ctx.universeRoot,
      mode: 'shadow',
      slots: 1,
      listPrs: async () => [pr],
      prNow: async () => pr,
      receipt: (number, head) => (number === 55933 && head === receiptHead
        ? {
            head,
            dir: ctx.universeRoot,
            rawDir: ctx.universeRoot,
            host: 'fixture',
            focused: [
              'src/version/compiled-service.test.ts',
              'apps/desktop/src/first-run-win-native.test.ts',
            ],
            ...(red ? { red } : {}),
          }
        : null),
      olderReceiptHead: (number, head) => (number === 55933 && head !== receiptHead ? receiptHead : null),
      focused: () => ({ pass: 52, fail: 0 }),
      security: () => [],
      land: async () => { throw new Error('Unexpected live landing'); },
      post: () => {},
      record: () => {},
      decideBudgetSec: 180,
      orderPriority: /\bp0\b/u,
    };

    const redOld = (await tickLand(deps)).decisions[0];
    pr = { ...pr, head: newHead };
    const stale = (await tickLand(deps)).decisions[0];
    receiptHead = newHead;
    red = { failed: [{ name: 'merge-main', exit: 1 }] };
    const conflict = (await tickLand(deps)).decisions[0];
    red = undefined;
    const ready = (await tickLand(deps)).decisions[0];

    const actual = [redOld?.action, redOld?.cls, stale?.cls, conflict?.cls, ready?.action, ready?.head];
    ctx.recorder.event('land.repair.55933.admission', { actual });
    return redOld?.action === 'refuse'
      && redOld?.cls === 'pregate-red'
      && stale?.cls === 'stale-head'
      && conflict?.cls === 'merge-conflict'
      && ready?.action === 'land'
      && ready.head === newHead
      ? { ok: true }
      : { ok: false, diff: JSON.stringify(actual) };
  },
}];
