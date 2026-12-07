import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { loadSimWorldPack } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './hand-pool-implcap.js';

test('HAND-POOL-IMPLCAP-UNIT-MISMATCH done-when', async () => {
  const pack = loadSimWorldPack('supervisors', resolve(import.meta.dir, '../../worlds'));
  expect(pack.scenarios.find((scenario) => scenario.id === simWorldScenarios[0]!.id)?.module)
    .toBe('src/ux-sim/sim-world/supervisors/hand-pool-implcap.ts');
  const ctx = { recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
});
