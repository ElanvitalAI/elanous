import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-FAIL-STRUCT-98F7731B2FC7D707F353-343-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';
for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect(await scene.run({ recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
});
for (const scene of simWorldScenarios) for (const seed of [1, 2, 3]) test(`${scene.id} seed ${seed}`, async () => {
  expect(await scene.run({ seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
});
