import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-IMMUNE-BODY-ZONE-FIELD-CAPTAINS-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';
test('five live body captains persist rows and hand off synthetic failures', async () => {
  expect(await simWorldScenarios[0]!.run({} as SimWorldScenarioContext)).toEqual({ ok: true });
});
