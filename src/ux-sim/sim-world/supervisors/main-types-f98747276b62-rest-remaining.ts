import { simWorldScenarios as typechecks } from './goal-main-types-f98747276b62-proof.js';
import { simWorldScenarios as recovery } from '../land/GOAL-POST-LAND-CORE-49884-PROOF.js';
import { simWorldScenarios as baseline } from '../land/GOAL-POST-LAND-CORE-50650-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Partial evidence: the original diagnostic list for the remaining work is not available here.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-F98747276B62-REST-REMAINING',
  title: 'Previously repaired recovery and GCP proof paths remain sound',
  async run(ctx) {
    const types = typechecks[0];
    const recovered = recovery[0];
    const gcp = baseline[0];
    if (!types || !recovered || !gcp) return simWorldFailure('required proof scene is missing');
    const typed = await types.run(ctx);
    if (!typed.ok) return simWorldFailure('parent land proofs must typecheck', typed.diff);
    const recoveryResult = await recovered.run(ctx);
    if (!recoveryResult.ok) return simWorldFailure('recovery proof failed', recoveryResult.diff);
    const baselineResult = await gcp.run(ctx);
    if (!baselineResult.ok) return simWorldFailure('GCP baseline proof failed', baselineResult.diff);
    return { ok: true };
  },
}];
