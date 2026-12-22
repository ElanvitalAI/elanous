import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-IMMUNE-UMBRELLA-0424-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('supervisors/GOAL-IMMUNE-UMBRELLA-0424-PROOF', async () => {
  expect(await simWorldScenarios[0]!.run({} as SimWorldScenarioContext)).toEqual({ ok: true });
});
