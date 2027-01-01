// Keep the scene already shipped with the piece, and measure the open failure through its own proof.
import { simWorldScenarios as existing } from './goal-case-repair-db77cb3e-11375-1-proof.js';
import { simWorldScenarios as proof } from './GOAL-FAIL-STRUCT-DB77CB3EA015EDFC02B1-11375-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-FE0327B493422B9E62E0050B-REST-OPEN',
  title: 'The open failure is measured and the existing scene still passes',
  async run(ctx) {
    const previous = await existing[0]!.run(ctx);
    ctx.recorder.event('existing-piece-scene', { ok: previous.ok });
    if (!previous.ok) return simWorldFailure('existing piece scene failed', JSON.stringify(previous));
    const result = await proof[0]!.run(ctx);
    ctx.recorder.event('open-proof', { ok: result.ok });
    if (!result.ok) return simWorldFailure('open failure proof failed', JSON.stringify(result));
    return { ok: true };
  },
}];
