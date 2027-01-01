// LAND-REPAIR-56098-1: exercise landing admission with receipts for the candidate head.
import { join } from 'node:path';
import { tickLand } from '../../../land-graph/land-graph.js';
import { landWorld, pr } from './delegates.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-56098-C2',
  title: 'A conflicting or red merged head remains blocked',
  async run(ctx) {
    const candidate = pr(56098, ['src/loop-agent/v3/rights-turn-kind-repair-56098.ts']);
    for (const variant of ['conflict', 'red', 'green'] as const) {
      const { deps, landed } = landWorld(join(ctx.universeRoot, variant), [candidate], undefined);
      const receipt = deps.receipt(candidate.number, candidate.head)!;
      const result = await tickLand({
        ...deps, synthetic: true,
        receipt: () => variant === 'conflict'
          ? { ...receipt, red: { failure: 'MAIN_MERGE_CONFLICT', failed: [{ name: 'merge-main', exit: 1 }] } }
          : variant === 'red'
            ? { ...receipt, red: { failed: [{ name: 'baseline-ratchets', exit: 1 }] } }
            : receipt,
      });
      const decision = result.decisions.find(row => row.pr === 56098);
      ctx.recorder.event('landing.admission', { variant, decision, landed });
      const expected = variant === 'conflict' ? 'merge-conflict' : variant === 'red' ? 'pregate-red' : 'land';
      if (result.error || (decision?.cls ?? decision?.action) !== expected
        || JSON.stringify(landed) !== (variant === 'green' ? '[56098]' : '[]')) {
        return simWorldFailure('Unexpected landing decision', JSON.stringify({ variant, decision, landed, error: result.error }));
      }
    }
    return { ok: true };
  },
}];
