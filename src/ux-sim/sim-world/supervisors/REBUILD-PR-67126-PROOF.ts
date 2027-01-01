import { simWorldScenarios as healthScenes } from '../nexus/apps-health-on-card.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the real Nexus scene, including its authorization, health, restart and action boundaries.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-67126-PROOF',
  title: 'App health card boundaries through the Nexus entry',
  run: ctx => healthScenes[0]!.run(ctx),
}];
