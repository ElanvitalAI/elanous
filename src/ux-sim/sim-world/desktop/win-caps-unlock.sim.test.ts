import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios, verifyUnlockedRowScene } from './win-caps-unlock.js';

test('WIN-CAPS-UNLOCK scenes pass through the real doctor entry and cross-verify unlocked scenes', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['win-caps-unlock.doctor', 'win-caps-unlock.release']);
  expect(verifyUnlockedRowScene({ id: 'harness', scene: 'WIN-MISSION-NATIVE' })).toEqual({
    id: 'harness', scene: 'WIN-MISSION-NATIVE', slug: 'win-mission-native',
  });
});
