import { simWorldScenarios as bodyReviewScenarios } from '../elan-organ/hetero-body-review.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = bodyReviewScenarios.map((scenario) => ({
  ...scenario,
  id: 'HETERO-M2-BODY-ADAPTER-4-2',
}));
