import { simWorldScenarios as hands } from '../hands/tui-waiting-turn-cpu.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-BFD1B9BB8BFF8290C663-REST-OPEN',
  title: 'The real TUI stays within the waiting-turn CPU policy',
  async run(ctx) {
    const scene = hands.find(item => item.id === 'TUI-WAITING-TURN-CPU');
    if (!scene) throw new Error('The existing waiting-turn CPU scene is missing');
    return scene.run(ctx);
  },
}];
