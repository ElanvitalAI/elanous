import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as roomScenarios } from './GOAL-HOST-ROOM-HEALS-PROOF.js';

const proof = roomScenarios.find((scenario) => scenario.id === 'GOAL-HOST-ROOM-HEALS-PROOF');
if (!proof) throw new Error('supervisors/GOAL-HOST-ROOM-HEALS-PROOF scene is missing');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROOM-HOLD-BEFORE-THE-LIST',
  title: 'Keep a server room reading and hold before the slow clean-up list, and move to the next server on the next pass',
  run: (ctx) => proof.run(ctx),
}];
