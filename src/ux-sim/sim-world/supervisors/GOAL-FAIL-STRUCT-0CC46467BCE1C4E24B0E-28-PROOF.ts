import { simWorldScenarios as landed } from '../ops/fail-struct-0cc46467bce1c4e24b0e-28.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the landed regression's synthetic ticks at the real catch and refresh entry points.
export const simWorldScenarios: SimWorldScenario[] = [{ ...landed[0], id: 'GOAL-FAIL-STRUCT-0CC46467BCE1C4E24B0E-28-PROOF' }];
