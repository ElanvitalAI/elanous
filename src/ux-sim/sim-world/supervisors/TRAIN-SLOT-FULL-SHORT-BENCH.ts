import { rowRed, simWorldScenarios as landed } from '../land/slot-full-short-bench.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// C1 names seven land scenes, not merely whichever subset happens to be registered.
const expected = ['FULL', 'MEMORY', 'UNSAID', 'MEMORY-THEN-FULL', 'LEDGER-VALUE', 'HEALTH', 'COLD']
  .map(name => `TRAIN-SLOT-FULL-SHORT-BENCH-${name}`);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRAIN-SLOT-FULL-SHORT-BENCH',
    title: 'A check host whose slots were only full comes back after minutes (all 7 land scenes)',
    async run(ctx) {
      const ids = landed.map(scenario => scenario.id);
      if (ids.length !== expected.length || expected.some(id => !ids.includes(id)))
        return simWorldFailure(`C1 has the wrong land scenes: expected ${expected.join(', ')}, observed ${ids.join(', ')}.`);
      for (const row of ['E1-MEMORY', 'E1-UNSAID', 'U1'] as const) {
        const red = await rowRed(row);
        if (red) return simWorldFailure(red);
      }
      for (const scenario of landed) {
        const result = await scenario.run(ctx);
        if (!result.ok) return result;
      }
      return { ok: true };
    },
  },
];
