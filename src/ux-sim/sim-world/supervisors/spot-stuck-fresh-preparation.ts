// Exercise the existing fresh-host and relay-diagnostic proofs together.
// These proofs fake the relay and lease during preparation; they do not establish
// the absence of side effects in those real implementations.
import { simWorldScenarios as fresh } from './spot-stuck-think-no-answer-dd0e44-rest-w2-rest-u1.js';
import { simWorldScenarios as relay } from './spot-stuck-think-no-answer-dd0e44-rest-w2-rest-e1.js';
import { simWorldScenarios as original } from './goal-spot-stuck-think-no-answer-dd0e44-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-STUCK-FRESH-PREPARATION',
  title: 'Fresh preparation completes without prohibited setup',
  async run(ctx) {
    const preparation = await fresh[0]!.run(ctx);
    if (!preparation.ok) return preparation;
    const diagnostic = await relay[0]!.run(ctx);
    if (!diagnostic.ok) return diagnostic;
    return original[0]!.run(ctx);
  },
}];
