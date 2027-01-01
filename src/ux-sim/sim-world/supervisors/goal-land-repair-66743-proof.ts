import { simWorldScenarios as repairScenarios } from './goal-case-repair-f5df863e-23858-1-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66743-PROOF',
  title: 'Split repair admission preserves parent and malformed ID behavior',
  run: ctx => repairScenarios[0]!.run(ctx),
}];
