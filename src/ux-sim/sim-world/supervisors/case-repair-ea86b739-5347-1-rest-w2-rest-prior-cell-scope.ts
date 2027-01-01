// Partial evidence only: the authoritative prior-cell contract remains unavailable.
// Run the existing release-hold scenario under the requested cell's SimKit ID.
import { simWorldScenarios as prior } from './case-repair-ea86b739-5347-1-rest-w2.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-EA86B739-5347-1-REST-W2-REST-PRIOR-CELL-SCOPE',
  title: 'Prior release repair hold remains protected (partial scope)',
  async run(ctx) {
    const scenario = prior.find(s => s.id === 'CASE-REPAIR-EA86B739-5347-1-REST-W2');
    if (!scenario) return simWorldFailure('Prior release repair scene is missing');
    const result = await scenario.run(ctx);
    if (!result.ok) return simWorldFailure('Prior release repair behavior changed', result.diff);
    ctx.recorder.event('prior-release-repair', { status: 'preserved', fullContract: 'unavailable' });
    return { ok: true };
  },
}];
