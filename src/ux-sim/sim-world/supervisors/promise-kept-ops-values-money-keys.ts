// Partial evidence: reuse every assertion in the existing money-keys scene, including the YAML ratchet.
// Remote snapshot consumption and signed-row-only resolution remain unverified by this scene.
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as existing } from './OPS-VALUES-MONEY-KEYS.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-OPS-VALUES-MONEY-KEYS',
  title: 'Money YAML ratchet and existing ledger checks (partial)',
  async run(ctx) { return existing[0]!.run(ctx); },
}];
