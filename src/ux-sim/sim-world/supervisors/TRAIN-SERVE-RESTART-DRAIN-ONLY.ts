// TRAIN-SERVE-RESTART-DRAIN-ONLY — Composite sim-world pack covering C1, C2, C3, E1, and U1.
import { simWorldScenarios as c1 } from './train-serve-restart-drain-only-rest-c1.js';
import { simWorldScenarios as c2 } from './train-serve-restart-drain-only-rest-c2.js';
import { simWorldScenarios as c3 } from './train-serve-restart-drain-only-rest-c3.js';
import { simWorldScenarios as e1 } from './train-serve-restart-drain-only-rest-e1.js';
import { simWorldScenarios as u1 } from './train-serve-restart-drain-only-rest-u1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { ...c1[0]!, id: 'TRAIN-SERVE-RESTART-DRAIN-ONLY-C1' },
  { ...c2[0]!, id: 'TRAIN-SERVE-RESTART-DRAIN-ONLY-C2' },
  { ...c3[0]!, id: 'TRAIN-SERVE-RESTART-DRAIN-ONLY-C3' },
  { ...e1[0]!, id: 'TRAIN-SERVE-RESTART-DRAIN-ONLY-E1' },
  { ...u1[0]!, id: 'TRAIN-SERVE-RESTART-DRAIN-ONLY-U1' },
];
