// The contract row reuses the existing BRD scene and its real runtime path.
import { simWorldScenarios as brdScenes } from './BRD-BREACH-COOLDOWN-NEXT-LEVER.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BRD-BREACH-COOLDOWN-NEXT-LEVER-ROWS',
    title: 'BRD breach cooldown alternative lever',
    run: brdScenes[0]!.run,
  },
];
