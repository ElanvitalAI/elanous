import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-WIN-RESOURCES-MISSING-CAPS-LIMITS-YAML-PROOF.js';

for (const seed of [1, 2]) {
  test(`Windows packaged capability limits · seed ${seed}`, async () => {
    const [scenario] = simWorldScenarios;
    const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
    expect(await scenario.run({
      world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed, universeRoot: '',
      random: () => 0, device: () => { throw new Error('Unexpected device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder,
    })).toEqual({ ok: true });
  });
}
