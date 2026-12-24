import { join, resolve } from 'node:path';
import { tickLand } from '../../../land-graph/land-graph.js';
import { loadSimWorldPack, simPackCollisions } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { landWorld, pr } from './delegates.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48746-PROOF',
  title: 'A uniquely registered proof and a same-head green receipt admit the repaired PR',
  async run(ctx) {
    const id = 'GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF';
    const pack = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT);
    const registrations = pack.scenarios.filter(row => row.id === id);
    const collisions = simPackCollisions(DEFAULT_SIM_WORLD_PACK_ROOT).filter(row => row.id === id);
    const module = 'src/ux-sim/sim-world/supervisors/GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF.ts';
    if (registrations.length !== 1 || registrations[0]?.module !== module || collisions.length !== 0) {
      return simWorldFailure(JSON.stringify({ registrations, collisions }), 'registration ownership');
    }
    const candidate = pr(48746, [resolve(module)]);
    for (const variant of ['missing', 'stale', 'conflict', 'red', 'green'] as const) {
      const { deps, landed } = landWorld(join(ctx.universeRoot, variant), [candidate], undefined);
      const receipt = deps.receipt(candidate.number, candidate.head)!;
      const result = await tickLand({
        ...deps, synthetic: true,
        receipt: () => variant === 'missing' ? null
          : variant === 'stale' ? { ...receipt, head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }
          : variant === 'conflict' ? { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } }
          : receipt,
        focused: () => variant === 'red' ? { pass: 0, fail: 1 } : { pass: 1, fail: 0 },
      });
      const decision = result.decisions.find(row => row.pr === 48746);
      ctx.recorder.event('land.repair.48746', { variant, decision, landed });
      const expectedClass = variant === 'missing' || variant === 'stale' ? 'no-receipt'
        : variant === 'conflict' ? 'merge-conflict' : variant === 'red' ? 'baseline-failing-focused' : null;
      if (result.error || landed.join(',') !== (variant === 'green' ? '48746' : '')
        || (decision?.cls ?? null) !== expectedClass) {
        return simWorldFailure(JSON.stringify({ variant, decision, landed, error: result.error }), 'landing admission');
      }
    }
    return { ok: true };
  },
}];
