import { simWorldScenarios as existingScenes } from './HOST-TOLD-WHEN-A-SCREEN-IS-LOST.js';
import type { SimWorldScenario } from '../types.js';

const existingScene = existingScenes[0]!;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-TOLD-WHEN-A-SCREEN-IS-LOST-REST-OPEN',
  title: 'Device status survives transport loss and restart',
  async run(ctx) {
    return existingScene.run(ctx);
  },
}];
