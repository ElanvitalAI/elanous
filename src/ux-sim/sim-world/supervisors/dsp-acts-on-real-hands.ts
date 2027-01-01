import { simWorldScenarios as dspScenarios } from '../dsp/dsp-acts-on-real-hands.js';

const supervisorScenario = {
  ...dspScenarios[0]!,
  id: 'GOAL-DSP-ACTS-ON-REAL-HANDS-SUPERVISORS-PROOF',
} as const;

export const simWorldScenarios = [supervisorScenario] as const;
