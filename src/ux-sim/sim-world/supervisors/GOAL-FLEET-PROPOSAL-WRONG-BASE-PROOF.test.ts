import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FLEET-PROPOSAL-WRONG-BASE-PROOF.js';

test('supervisors/GOAL-FLEET-PROPOSAL-WRONG-BASE-PROOF', async () => {
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, 30000);
