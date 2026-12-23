import { runLandlineHandLaneRegression } from '../ops/landline-hand-lane-absorb.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LANDLINE-HAND-LANE-ABSORB-PROOF',
    title: 'Prove owner result files ride the land-batch train through the four hand-lane gates with no hand ingest',
    run: runLandlineHandLaneRegression,
  },
];
