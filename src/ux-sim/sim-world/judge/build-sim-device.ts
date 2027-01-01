import { simWorldScenes } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-SCORER-SETTLES-SECURITY4-PROOF', title: 'Judge simulation device registers and runs its security settlement scene',
  async run(ctx) {
    if (!simWorldScenes('judge')?.has('POST-LAND-SCORER-SETTLES-SECURITY4')) return { ok: false, diff: 'judge settlement scene is not registered' };
    const { simWorldScenarios: scenes } = await import('./POST-LAND-SCORER-SETTLES-SECURITY4.js');
    return scenes[0]!.run(ctx);
  },
}];
