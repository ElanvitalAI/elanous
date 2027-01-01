import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as baseScenarios } from './goal-main-broken-web-build-4c0cb79b57d5-proof.js';

const baseScenario = baseScenarios[0]!;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...baseScenario,
  id: 'REBUILD-PR-66309-PROOF',
}];
