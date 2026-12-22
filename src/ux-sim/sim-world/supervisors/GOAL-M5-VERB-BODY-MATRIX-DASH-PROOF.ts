import { verbBodyMatrixScenario } from './VERB-BODY-MATRIX-KPI.js';

// Observation only: setsid, double-fork, sync-busy, reaper, Windows and inherited-fd are not applicable.
export const simWorldScenarios = [verbBodyMatrixScenario(
  'GOAL-M5-VERB-BODY-MATRIX-DASH-PROOF', ['graph', 'verb-matrix'],
)];
