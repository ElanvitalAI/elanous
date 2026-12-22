import { equal } from 'node:assert/strict';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as placement } from '../enterprise/review-placement-outbox-rc-fu.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Set to reproduce the merged proof: a mismatched admission throws and the harness marks infra-error. */
export const ADMISSION_THROW_FLAG = 'ELANOUS_MUTATION_THROW_ADMISSION';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48812-PROOF',
  title: 'A failed fetch retains the outbox and only a clean same-head receipt admits #48812',
  async run(ctx) {
    const result = await placement[0]!.run(ctx);
    if (!result.ok) return result;
    const diffs: string[] = [];
    const mutate = process.env[ADMISSION_THROW_FLAG] === '1';

    for (const outcome of ['stale-head', 'baseline-failing-focused', 'merge-conflict', 'landed']) {
      const world = new LandWorld(ctx.seed, outcome === 'merge-conflict'
        ? { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) } : {});
      try {
        const pr = world.add({
          number: 48812, files: ['src/ux-sim/sim-world/enterprise/review-placement-outbox-rc-fu.ts'],
          ...(outcome === 'stale-head' && { receiptHead: 'f5c22edb3767b0274c1f7b73c8333f468a22a9fd' }),
          ...(outcome === 'baseline-failing-focused' && { focused: { pass: 1, fail: 1 } }),
        });
        await world.tick();
        const merged = world.merges.get(pr.number) ?? 0;
        const observed = merged ? 'landed' : world.lastClass(pr.number);
        ctx.recorder.event('land.outbox.admission', { observed, merged, mode: 'live' });
        const want = mutate ? `${outcome}-mutated` : outcome;
        if (mutate) equal(observed, want);
        else if (observed !== want) diffs.push(`admission ${outcome}: got ${String(observed)} want ${want}`);
        if (!mutate && merged !== (outcome === 'landed' ? 1 : 0)) diffs.push(`merges ${outcome}: got ${merged}`);
        if (!mutate && world.violations.length !== 0) diffs.push(`violations ${outcome}: ${world.violations.join('; ')}`);
      } finally {
        world.dispose();
      }
    }
    return diffs.length ? simWorldFailure(diffs.join('\n')) : { ok: true };
  },
}];
