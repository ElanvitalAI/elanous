import { simWorldScenarios as guardianScenarios } from '../guardian/lane-host-share-pregate-first.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...guardianScenarios[0]!,
  id: 'GOAL-LANE-HOST-SHARE-PREGATE-FIRST-PROOF',
  title: 'Shared host allocation prioritizes pregate',
}];
