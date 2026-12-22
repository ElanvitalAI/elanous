import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-IMMUNE-HEAL-THROW-AND-FORGET-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('supervisors/GOAL-IMMUNE-HEAL-THROW-AND-FORGET-PROOF', async () => {
  expect(await simWorldScenarios[0]!.run({} as SimWorldScenarioContext)).toEqual({ ok: true });
});
