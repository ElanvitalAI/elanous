import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as shared } from '../supervisors/review-shows-neighbor-files.js';

// The same scene under the name of this cell, so both packs always check the same things.
export const simWorldScenarios: readonly SimWorldScenario[] = shared.map(scene => ({
  ...scene, id: 'OPEN-FINDINGS-CLOSED-REVIEW-SHOWS-NEIGHBOR-FILES',
}));
