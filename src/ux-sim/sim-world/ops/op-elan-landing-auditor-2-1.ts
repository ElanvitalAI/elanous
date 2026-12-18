import { runLandingAuditorProof } from '../supervisors/goal-op-elan-landing-auditor-2-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OP-ELAN-LANDING-AUDITOR-2-1',
    title: 'Landing audit attributes train reds and escalates an unconsumed prescription',
    run: runLandingAuditorProof,
  },
];
