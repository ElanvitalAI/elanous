import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as originalScenarios } from './LAND-RELEASE-MUST-FIRST.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-BB2DC959FAD97BE27AAE-REST-REMAINING',
  title: 'Release must-land scene stays green on a second run in the same folder',
  async run(ctx) {
    const original = originalScenarios.find(s => s.id === 'LAND-RELEASE-MUST-FIRST');
    if (!original) return simWorldFailure('Original release must-land scene is missing', 'Cannot verify repeated execution');
    for (let run = 1; run <= 2; run++) {
      const result = await original.run({ ...ctx, scenarioId: 'LAND-RELEASE-MUST-FIRST' });
      if (!result.ok) return result;
      ctx.recorder.event('recovery.must-first-passed', { run });
    }
    return { ok: true };
  },
}];
