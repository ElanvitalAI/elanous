import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './finding-repair-pool-assign-picks-busy-hand.js';

for (const seed of [1, 2, 3]) {
  test(`finding repair scene seed ${seed}`, async () => {
    const ctx = { seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    const outcome = await simWorldScenarios[0]!.run(ctx);
    if (!outcome.ok) throw new Error(outcome.diff);
    expect(outcome).toEqual({ ok: true });
  });
}
