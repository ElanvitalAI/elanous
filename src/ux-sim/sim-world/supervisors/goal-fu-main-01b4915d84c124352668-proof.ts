import { simWorldScenarios as releaseScenarios } from '../release/desktop-daily-win-sign-silent-fail.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-01B4915D84C124352668-PROOF',
  title: 'Run the recorded daily desktop signing failure scenario',
  async run(ctx) {
    const scene = releaseScenarios.find(s => s.id === 'DESKTOP-DAILY-WIN-SIGN-SILENT-FAIL');
    if (!scene) return simWorldFailure('Recorded release scenario is missing');
    return scene.run({ ...ctx, world: 'release', scenarioId: scene.id });
  },
}];
