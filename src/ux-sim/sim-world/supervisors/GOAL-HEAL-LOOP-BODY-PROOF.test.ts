import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-HEAL-LOOP-BODY-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';
test('supervisors/GOAL-HEAL-LOOP-BODY-PROOF', async () => {
  expect(await simWorldScenarios[0]!.run({} as SimWorldScenarioContext)).toEqual({ ok: true });
}, 60_000);
