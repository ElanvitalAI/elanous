import { expect, test } from 'bun:test';
import { installedTick, simWorldScenarios } from './GOAL-HEAL-LOOP-POLICY-PATH-INSTALLED-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';
for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect(await scene.run({ recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
}, 60_000);
test('mutation: restoring the old read and uncaught error makes all three scenes RED', async () => {
  for (const mode of ['present', 'missing', 'invalid'] as const)
    await expect(installedTick(mode, true)).rejects.toThrow();
}, 60_000);
