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
      // U1: a runner timeout followed by two silent hosts, using the real train entry.
      const combined = await train({ prs: 1, behind: 500,
        pretsc: () => ({ verdict: 'unmeasured', detail: 'pre-tsc@h rc=124' }),
        check: (_cars, excluded) => ({ verdict: 'unmeasured', detail: 'host silent', measuredHost: excluded.has('host-a') ? 'host-b' : 'host-a' }),
      }, ctx.universeRoot);
      const expectedRows = [
        { event: 'train.unmeasured-lands', what: 'pre-tsc', cars: [1], heads: ['h1'], commit: 'm0+1', detail: 'timeout' },
        { event: 'train.unmeasured-lands', what: 'check', cars: [1], heads: ['h1'], commit: 'm0+1', detail: 'host silent' },
      ];
      const observedRows = combined.rows.filter(row => row.event === 'train.unmeasured-lands');
      if (JSON.stringify(observedRows) !== JSON.stringify(expectedRows)) return simWorldFailure(`U1 expected ledger ${JSON.stringify(expectedRows)}, observed ${JSON.stringify(observedRows)}.`);
      if (combined.asked !== 2 || combined.checks.some(c => c.landed.length) || !combined.checks[1]?.excluded.includes('host-a') || combined.landed !== '1')
        return simWorldFailure(`U1 expected two checks before landing, second excluding host-a, and PR 1 landed; observed ${JSON.stringify(combined)}.`);
      if (combined.receipts.length !== 1 || combined.receipts[0]?.unmeasured !== 'host silent · pre-tsc: timeout')
        return simWorldFailure(`U1 expected unmeasured receipt with both reasons, observed ${JSON.stringify(combined.receipts)}.`);
      for (const scenario of landed) {
        const result = await scenario.run(ctx);
        if (!result.ok) return result;
      }
      return { ok: true };
    },
  },
];
