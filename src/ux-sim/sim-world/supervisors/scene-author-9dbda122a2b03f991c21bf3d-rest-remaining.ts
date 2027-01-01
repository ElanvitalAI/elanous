// Execute the original proof, including its synthetic refusal retries and listed clock assertions.
import { simWorldScenarios as proof } from './GOAL-FU-MAIN-B6BAB635E9B1B30EAFBC-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-9DBDA122A2B03F991C21BF3D-REST-REMAINING',
  title: 'Refusal retries and injected listing clock are measured',
  run: ctx => proof[0]!.run(ctx),
}];
