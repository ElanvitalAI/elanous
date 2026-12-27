// #52332 approved leaving both checks to main; exercise the shipped pregate through the original scene.
// Changes: tests only — correct receipt-step assertions and fixture and register their scene; shipped pregate behavior is unchanged.
import { omitsStep, simWorldScenarios as receipts } from './JUDGE-RECEIPT-SKIPS-RATCHET.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-GRAPHS-2',
  title: 'Landed receipts disclose omitted checks and open receipts enforce them',
  async run(ctx) {
    // A step with an exit code must not be mistaken for an absent step on either receipt.
    if (omitsStep('focused:0 changed-tsc:0', 'changed-tsc') !== false ||
        omitsStep('focused:0 ratchet:1', 'ratchet') !== false ||
        omitsStep('diff-check:0 focused:0', 'changed-tsc') !== true ||
        omitsStep('diff-check:0 focused:0', 'ratchet') !== true)
      return simWorldFailure('receipt predicate: expected present steps to be detected and absent steps omitted');
    const result = await receipts[0]!.run(ctx);
    if (!result.ok) return simWorldFailure(`shipped pregate receipt comparison: ${JSON.stringify(result)}`);
    return { ok: true };
  },
}];
