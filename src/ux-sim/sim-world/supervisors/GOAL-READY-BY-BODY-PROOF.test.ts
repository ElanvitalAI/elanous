import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-READY-BY-BODY-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect(await scene.run({ recorder: { event: () => {}, step: () => {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
});
