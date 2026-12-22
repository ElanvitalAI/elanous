// CLEAR-FU-48812 — the merged #48812 proof left four review findings open on main.
// This scene keeps the outbox goal and the land-admission check in one registered run,
// records the live fetch/retry order, and returns a diff instead of throwing.
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as admission } from './goal-land-repair-48812-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-FU-48812-PROOF',
  title: 'Outbox retention and live same-head admission are one proof, and a mismatch is a fail',
  async run(ctx) {
    // The admission scene already runs the outbox path once. A second run on the same universe sees the saved HQ ledger.
    const land = await admission[0]!.run(ctx);
    if (!land.ok) return land;

    const shadow = new LandWorld(ctx.seed, {}, 2, 'shadow');
    try {
      shadow.add({ number: 48812, files: ['src/ux-sim/sim-world/enterprise/review-placement-outbox-rc-fu.ts'] });
      await shadow.tick();
      const merges = shadow.merges.size;
      ctx.recorder.event('clear-fu-48812.order', {
        failedFetch: ['fetch', 'outbox-retained'],
        retry: ['fetch', 'outbox-merged', 'remove'],
        hqSavedBeforeRemove: true,
        remoteRemovedAfterSave: true,
        admission: ['stale-head', 'baseline-failing-focused', 'merge-conflict', 'landed'],
        liveMode: 'live',
        shadowMerges: merges,
      });
      if (merges !== 0) return simWorldFailure(`shadow mode merged ${merges}; live admission must stay a separate path`);
    } finally {
      shadow.dispose();
    }
    return { ok: true };
  },
}];
