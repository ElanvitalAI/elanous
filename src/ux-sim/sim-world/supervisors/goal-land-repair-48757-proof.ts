import { join } from 'node:path';
import { tickLand } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as waiver } from '../guardian/pregate-hold-ignores-op-waiver.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { landWorld, pr } from './delegates.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48757-PROOF',
  title: 'Recheck OP waiver coverage and admit only a green receipt for the repaired head',
  async run(ctx) {
    const replay = await waiver[0]!.run(ctx);
    if (!replay.ok) return replay;

    const candidate = pr(48757, ['src/ux-sim/sim-world/guardian/pregate-hold-ignores-op-waiver.ts']);
    for (const variant of ['stale', 'conflict', 'red', 'green']) {
      const { deps, landed } = landWorld(join(ctx.universeRoot, variant), [candidate], undefined);
      const receipt = deps.receipt(candidate.number, candidate.head)!;
      const result = await tickLand({
        ...deps, synthetic: true,
        receipt: () => variant === 'stale' ? { ...receipt, head: '8ea783c6f57ae662f9b0b0890c2ba931b6da4624' }
          : variant === 'conflict' ? { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } }
          : receipt,
        focused: () => variant === 'red' ? { pass: 0, fail: 1 } : { pass: 1, fail: 0 },
      });
      const decision = result.decisions.find(d => d.pr === candidate.number);
      ctx.recorder.event('land.admission', { variant, decision, landed });
      if (result.error || landed.join(',') !== (variant === 'green' ? '48757' : '')
        || (variant === 'stale' && decision?.cls !== 'no-receipt')
        || (variant === 'conflict' && decision?.cls !== 'merge-conflict')
        || (variant === 'red' && decision?.cls !== 'baseline-failing-focused')) {
        return simWorldFailure(JSON.stringify({ decision, landed, error: result.error }), variant);
      }
    }
    return { ok: true };
  },
}];
