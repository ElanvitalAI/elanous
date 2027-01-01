import { simWorldScenarios as addressScenes } from '../nexus/ACTION-CALLS-MY-ADDRESS.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the shipped action, consent, and event-rule doors with the scene's fake phone and network.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64673-PROOF',
  title: 'An address call still waits for consent with current event rules',
  run: (ctx) => addressScenes[0]!.run(ctx),
}];
