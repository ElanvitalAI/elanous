import { join } from 'node:path';
import { tickLand } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { landWorld, pr } from './delegates.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-53120-REST-REMAINING',
  title: 'Landing requires a green receipt for the repaired head',
  async run(ctx) {
    const candidate = pr(53120, ['src/ux-sim/sim-world/supervisors/pwa-install-tree-desktop-import.ts']);
    for (const variant of ['stale', 'red', 'green'] as const) {
      const { deps, landed } = landWorld(join(ctx.universeRoot, variant), [candidate], undefined);
      const receipt = deps.receipt(candidate.number, candidate.head)!;
      const result = await tickLand({
        ...deps, synthetic: true,
        receipt: () => variant === 'stale' ? { ...receipt, head: '8ea783c6f57ae662f9b0b0890c2ba931b6da4624' } : receipt,
        focused: () => variant === 'red' ? { pass: 0, fail: 1 } : { pass: 1, fail: 0 },
      });
      const decision = result.decisions.find(d => d.pr === candidate.number);
      ctx.recorder.event('land.admission', { variant, decision, landed });
      if (result.error || landed.join(',') !== (variant === 'green' ? '53120' : '')
        || (variant === 'stale' && decision?.cls !== 'no-receipt')
        || (variant === 'red' && decision?.cls !== 'baseline-failing-focused')) {
        return simWorldFailure(JSON.stringify({ variant, decision, landed, error: result.error }));
      }
    }
    return { ok: true };
  },
}];
