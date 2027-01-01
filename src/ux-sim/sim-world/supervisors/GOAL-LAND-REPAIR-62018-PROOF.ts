import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as missionScenarios } from './MISSION-START-SAME-BRANCH-REFUSED.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62018-PROOF',
  title: 'Mission branch claims across state folders and damaged records',
  async run(ctx) {
    for (const id of ['MISSION-START-SAME-BRANCH-OTHER-FOLDER', 'MISSION-START-UNREADABLE-RECORD', 'MISSION-START-BRANCH-SAME-MOMENT']) {
      const scene = missionScenarios.find(scenario => scenario.id === id);
      if (!scene) return simWorldFailure(`Missing mission scenario: ${id}`);
      const result = await scene.run(ctx);
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
