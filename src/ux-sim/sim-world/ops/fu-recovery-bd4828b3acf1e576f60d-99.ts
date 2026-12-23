// FU-RECOVERY-BD4828B3ACF1E576F60D-99 — Fleet placement stays above target with running work and free hosts.
// Reuses the landed FAIL-STRUCT-BD4828B3ACF1E576F60D-99 regression (main already fixed this in #50570).
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as landed } from './fail-struct-bd4828b3acf1e576f60d-99.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-RECOVERY-BD4828B3ACF1E576F60D-99',
    title: 'Fleet placement stays above target with running work and free hosts',
    run: landed[0]!.run,
  },
];
