import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-RECOVERY-7C22F36E47EE96DD68E4-1899-PROOF.js';

test('supervisors/GOAL-FU-RECOVERY-7C22F36E47EE96DD68E4-1899-PROOF', async () => {
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, 30000);
