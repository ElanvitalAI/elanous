import { simWorldScenarios as office } from '../desktop/WINGRID-ADD-OR-CHANGE-ONE-PC.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-28959ACF8857FD29C7AF-REST-OPEN',
  title: 'Office membership changes keep other PCs working',
  async run(ctx) {
    const scene = office.find(s => s.id === 'WINGRID-ADD-OR-CHANGE-ONE-PC');
    if (!scene) return simWorldFailure('missing-scene', 'The office membership scene is missing');
    return scene.run(ctx);
  },
}];
