import { simWorldScenarios as proof } from '../supervisors/OPEN-FINDINGS-CLOSED-FU-RECOVERY-ED73E9CB7F4D3799AC1C-14.js';
import type { SimWorldScenario } from '../types.js';

// Keep the original recovery regression on the same real trigger → graph → CEO
// road as the review-closure scene, including its real-write freshness check.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...proof[0]!,
  id: 'FU-RECOVERY-ED73E9CB7F4D3799AC1C-14',
}];
