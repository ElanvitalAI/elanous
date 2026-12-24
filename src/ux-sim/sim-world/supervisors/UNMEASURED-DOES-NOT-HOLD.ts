import { simWorldScenarios as landed, train } from '../land/unmeasured-does-not-hold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'UNMEASURED-DOES-NOT-HOLD',
    title: 'A check without a result does not hold the landing train (all land scenes)',
    async run(ctx) {
      // C1: the six original land scenes must all be present and green. The before/after hour is a live measurement.
      for (const name of ['NO-HOST', 'RED-GOES-BACK-ALONE', 'PRE-CHECK-TIMEOUT', 'STILL-RUNNING', 'STOPPED', 'SWITCHED-OFF']) {
        const id = `UNMEASURED-DOES-NOT-HOLD-${name}`;
        const matches = landed.filter(s => s.id === id);
        if (matches.length !== 1) return simWorldFailure(`C1 expected one ${id} scene, observed ${matches.length}.`);
        const result = await matches[0]!.run(ctx);
        if (!result.ok) return simWorldFailure(`C1 expected ${id} green, observed red: ${JSON.stringify(result)}.`);
      }
      // U1 (partial): the real entry point must return the same landings that reached the external land port.
      const actual = await train({}, ctx.universeRoot);
      if (!actual.shipped || actual.status !== 'done' || actual.resultLanded !== '1,2,3' || actual.landed !== '1,2,3' || actual.named !== '1,2,3' || actual.what !== 'check')
        return simWorldFailure(`U1 real entry point did not land the unmeasured cars: ${JSON.stringify(actual)}`);
      for (const scenario of landed) {
        const result = await scenario.run(ctx);
        if (!result.ok) return result;
      }
      return { ok: true };
    },
  },
];
