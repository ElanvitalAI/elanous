// Rebuild proof: exercise the shipped canary row and its boundary cases in the existing scene.
import { simWorldScenarios as canary } from './promise-kept-m5-elan-canary-mission.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...canary[0],
  id: 'REBUILD-PR-57982-PROOF',
  title: 'The daily canary row comes from the mission',
}];
