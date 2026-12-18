import { simWorldScenarios as proof } from '../supervisors/GOAL-STAGE-CAPACITY-TRAIN-COUNTS-LANDED-PROOF.js';

export const simWorldScenarios = proof.map(scene => ({ ...scene, id: 'STAGE-CAPACITY-TRAIN-COUNTS-LANDED' }));
