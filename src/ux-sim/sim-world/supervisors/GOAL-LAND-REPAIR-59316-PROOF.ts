import { exerciseReviewQueue } from './REVIEW-QUEUE-NEVER-RUN.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59316-PROOF',
  title: 'Both review queue paths survive failures and retry',
  async run(ctx) {
    const train = await exerciseReviewQueue(ctx, 'train');
    if (!train.ok) return train;
    return exerciseReviewQueue(ctx, 'land');
  },
}];
