import { simWorldScenarios as proof } from '../supervisors/goal-fed-health-hourly-heal-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FED-HEALTH-HOURLY-HEAL',
  title: 'FED-HEALTH-HOURLY-HEAL proof: council escalation, rx.jsonl transitions, covered front fallthrough, output rows, and GUARDIAN triad',
  run: ctx => proof[0]!.run(ctx),
}];
