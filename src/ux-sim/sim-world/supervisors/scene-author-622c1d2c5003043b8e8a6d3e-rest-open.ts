// Open remainder: preserve the existing real notes-public regression and do not
// turn its partial coverage into a claim that either done-when is proven.
import { simWorldScenarios as existing } from './public-note-says-only-what-was-measured.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-622C1D2C5003043B8E8A6D3E-REST-OPEN',
  title: 'Public notes make only measured claims',
  async run(ctx) {
    const baseline = existing[0];
    if (!baseline) return simWorldFailure('existing public-note scene missing', 'existing public-note scene missing');
    const observed = await baseline.run(ctx);
    ctx.recorder.event('public-note-existing-scene', { result: observed });
    if (!observed.ok) return observed;
    // A pass of the old case alone is insufficient: C1 needs the named real
    // entry and every contract check, and C2 needs behavioural revert evidence.
    return simWorldFailure('supervisor entry and revert contract remain unproven', 'supervisor entry and revert contract remain unproven');
  },
}];
