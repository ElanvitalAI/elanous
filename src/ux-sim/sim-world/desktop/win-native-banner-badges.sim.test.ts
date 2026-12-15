import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-native-banner-badges.js';

for (const scenario of simWorldScenarios) {
  test(scenario.id, async () => {
    const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
    const result = await scenario.run({
      world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1,
      universeRoot: '', random: () => 0, device: () => { throw new Error('no device'); }, recorder,
    });
    expect(result).toEqual({ ok: true });
  });
}
