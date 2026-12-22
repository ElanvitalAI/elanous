import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-IMMUNE-SELF-HEAL-RATE-KPI-PROOF.js';

test('supervisors/GOAL-IMMUNE-SELF-HEAL-RATE-KPI-PROOF', async () => {
  expect(await simWorldScenarios[0]!.run({} as SimWorldScenarioContext)).toEqual({ ok: true });
}, 60_000);
