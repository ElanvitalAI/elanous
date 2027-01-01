import { simWorldScenarios as rehearsal } from './SCENE-A-REHEARSAL-RUNS-IN-A-REAL-WINDOWS.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64877-PROOF',
  title: 'The Windows rehearsal reaches the shipped commands and restores the guest',
  run: ctx => rehearsal[0]!.run(ctx),
}];
