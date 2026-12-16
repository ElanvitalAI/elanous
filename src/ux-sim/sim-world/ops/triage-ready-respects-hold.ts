// The existing land proof exercises the production triage reader, reviewAdmission, row classifier and effects
// against isolated receipts and fake PRs. Reuse all its independent literal checks for this board cell.
import { simWorldScenarios as landProof } from '../land/GOAL-PREGATE-AUTO-READY-RESPECTS-REVIEW-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRIAGE-READY-RESPECTS-HOLD',
  title: 'Standing triage respects hold markers and open review musts',
  async run(ctx) {
    return landProof[0]!.run(ctx);
  },
}];
