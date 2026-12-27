import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-WIN-SIGN-SKIP-THIRD-PARTY-SIGNED-PROOF.js';

for (const seed of [1, 2]) {
  test(`Windows resource signing and receipt, seed ${seed}`, async () => {
    const scenario = simWorldScenarios[0]!;
    const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
    expect(await scenario.run({
      world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed, universeRoot: '', random: () => 0,
      device: () => { throw new Error('No device expected'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder,
    })).toEqual({ ok: true });
  });
}
