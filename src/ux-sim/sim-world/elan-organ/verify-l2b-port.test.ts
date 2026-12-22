import { expect, test } from 'bun:test';
import { simWorldScenarios } from './verify-l2b-port.js';
import type { SimWorldScenarioContext } from '../types.js';
for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect(await scene.run({} as SimWorldScenarioContext)).toEqual({ ok: true });
});
