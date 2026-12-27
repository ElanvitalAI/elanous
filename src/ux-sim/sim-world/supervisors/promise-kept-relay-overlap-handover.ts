// Partial evidence: exercise the existing shipped-entry handover proof, including refused yield.
// This does not prove uninterrupted availability; the main listener still yields before take.
import { simWorldScenarios as overlapProof } from './goal-relay-overlap-handover-proof-on-hq.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-RELAY-OVERLAP-HANDOVER',
  title: 'Relay handover preserves service',
  async run(ctx) {
    return overlapProof[0]!.run(ctx);
  },
}];
