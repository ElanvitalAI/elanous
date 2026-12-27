import { simWorldScenarios as recoveryProof } from './GOAL-FU-MAIN-17DC43DCE32363F2BDC7-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-64FC676E1E722AB9BDC6-PROOF',
  title: 'Relay quota proof typechecks and removing NODE_ENV reproduces TS2741',
  run: ctx => recoveryProof[0]!.run(ctx),
}];
