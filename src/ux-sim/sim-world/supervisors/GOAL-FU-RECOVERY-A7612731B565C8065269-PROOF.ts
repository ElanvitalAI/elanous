import { simWorldScenarios as scenarios } from '../desktop/an-outside-studio-runs-behind-a-wall.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = scenarios.map(scene => ({
  ...scene,
  id: 'GOAL-FU-RECOVERY-A7612731B565C8065269-22153-PROOF',
  title: 'Goal proof: outside studio runs behind a closed process wall',
}));
