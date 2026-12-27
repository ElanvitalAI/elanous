import { simWorldScenarios as repair } from './SEAT-ASSIGN-ALERTS-TO-ASSIGNER-REPAIR.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...repair[0]!,
  id: 'REBUILD-PR-52166-PROOF',
}];
