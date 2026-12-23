import { simWorldScenarios as landedScenarios } from '../ops/fail-struct-e878aab4b5eff76086c0-293.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the landed regression: it injects pregate receipts through the real
// receipt picker, repair and host retry paths, including same-base controls.
const landed = landedScenarios.find(s => s.id === 'FAIL-STRUCT-E878AAB4B5EFF76086C0-293');
if (!landed) throw new Error('Landed pregate regression scenario is missing');

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-E878AAB4B5EFF76086C0-293-PROOF',
  title: 'Stale-base pregate receipts do not cause a false host failure',
  run: landed.run,
}];
