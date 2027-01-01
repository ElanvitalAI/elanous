import { expect, test } from 'bun:test';
import { simWorldScenarios } from './goal-land-repair-55447-proof.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect(await scene.run({ universeRoot: process.env.TMPDIR ?? '/tmp', recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
});
