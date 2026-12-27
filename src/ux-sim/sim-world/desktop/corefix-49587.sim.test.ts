import { expect, test } from 'bun:test';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './corefix-49587.js';

test('COREFIX-49587 rejects incomplete cards through the real chat output path', async () => {
  expect(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === 'COREFIX-49587')).toBe(true);
  const scene = simWorldScenarios[0]!;
  for (const seed of [1, 2, 3, 4, 5]) {
    expect(await scene.run({ world: 'desktop', scenarioId: scene.id, engine: 'legacy', seed,
      universeRoot: '/tmp', random: () => 0, device: () => { throw new Error('no device'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: { event() {} } as unknown as SimWorldScenarioContext['recorder'] })).toEqual({ ok: true });
  }
});
