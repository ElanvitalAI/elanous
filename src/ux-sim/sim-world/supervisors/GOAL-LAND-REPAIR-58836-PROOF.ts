import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { simPackCollisions } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as fdaScenarios } from './GOAL-FU-MAIN-FDA77235F18D5FB08EBC-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58836-PROOF',
  title: 'The deduplicated FDA proof passes without collision, and the landing tick pins red/stale/conflicting heads while admitting the repaired head with a green same-head receipt',
  async run(ctx) {
    const collisions = simPackCollisions(DEFAULT_SIM_WORLD_PACK_ROOT).filter(
      c => c.id === 'GOAL-FU-MAIN-FDA77235F18D5FB08EBC-PROOF' || c.id === 'GOAL-LAND-REPAIR-58836-PROOF',
    );
    if (collisions.length > 0) {
      return { ok: false, diff: `Unexpected pack collisions: ${JSON.stringify(collisions)}` };
    }

    const fda = await fdaScenarios[0]!.run(ctx);
    if (!fda.ok) return fda;

    const oldHead = 'c63e5ec38d04dc797734e859186b5c741d2f947f';
    const newHead = 'd'.repeat(40);
    let pr: PrInfo = {
      number: 58836,
      head: oldHead,
      base: 'main',
      state: 'OPEN',
      draft: false,
      title: 'Repair PR #58836 pregate focused_RED',
      author: 'fixture',
      files: ['src/ux-sim/goal-fu-main-fda77235f18d5fb08ebc-proof.test.ts'],
    };
    let receiptHead = oldHead;
    let red: { failed: { name: string; exit: number }[] } | undefined = {
      failed: [{ name: 'focused', exit: 1 }],
    };

    const deps: LandDeps = {
      now: () => new Date('2026-12-28T11:00:00Z'),
      stateRoot: ctx.universeRoot,
      mode: 'shadow',
      slots: 1,
      listPrs: async () => [pr],
      prNow: async () => pr,
      receipt: (number, head) => (number === 58836 && head === receiptHead
        ? {
            head,
            dir: ctx.universeRoot,
            rawDir: ctx.universeRoot,
            host: 'fixture',
            focused: ['src/ux-sim/goal-fu-main-fda77235f18d5fb08ebc-proof.test.ts'],
            ...(red ? { red } : {}),
          }
        : null),
      olderReceiptHead: (number, head) => (number === 58836 && head !== receiptHead ? receiptHead : null),
      focused: () => (red?.failed.some(s => s.name === 'focused') ? { pass: 1, fail: 1 } : { pass: 2, fail: 0 }),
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
    ctx.recorder.event('land.repair.admission', { actual });
    return redOld?.action === 'refuse'
      && redOld?.cls === 'baseline-failing-focused'
      && stale?.cls === 'stale-head'
      && conflict?.cls === 'merge-conflict'
      && ready?.action === 'land'
      && ready.head === newHead
      ? { ok: true }
      : { ok: false, diff: JSON.stringify(actual) };
  },
}];
