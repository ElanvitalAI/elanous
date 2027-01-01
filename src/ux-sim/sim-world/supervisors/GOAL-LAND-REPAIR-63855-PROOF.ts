import { liaisonOwner } from '../../../kit/stage-capacity/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63855-PROOF',
  title: 'Repeated capacity owner lookups reuse the unchanged liaison map',
  async run(ctx) {
    const start = performance.now();
    const first = liaisonOwner('failure-inbox');
    const coldMs = performance.now() - start;
    const repeatedAt = performance.now();
    for (let i = 0; i < 200; i++) {
      if (liaisonOwner('failure-inbox') !== 'RUN-DOCTOR' || liaisonOwner('no-such-domain') !== null)
        return simWorldFailure('Owner lookups returned an incorrect or invented owner');
    }
    const repeatedMs = performance.now() - repeatedAt;
    if (first !== 'RUN-DOCTOR') return simWorldFailure('The real liaison map has an unexpected owner');
    if (repeatedMs > Math.max(2000, coldMs * 60)) return simWorldFailure(`Repeated map lookups took ${repeatedMs}ms after a ${coldMs}ms first lookup`);
    ctx.recorder.event('stage-capacity.owner-cache', { first, repeatedMs, coldMs });
    return { ok: true };
  },
}];
