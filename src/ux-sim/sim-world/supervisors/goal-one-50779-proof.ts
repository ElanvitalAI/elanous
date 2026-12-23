// GOAL-ONE-50779-PROOF — replay the frozen-outage intake with its actual observation times.
import { simWorldScenarios as outageScenarios } from '../ops/fail-struct-7d43b2bbc5b81b8b8a60-1345.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-50779-PROOF',
  title: 'Frozen outage observations retain their actual time span',
  run: outageScenarios[0]!.run,
}];
