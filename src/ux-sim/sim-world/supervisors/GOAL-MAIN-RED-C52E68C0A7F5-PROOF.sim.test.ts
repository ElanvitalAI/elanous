import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-MAIN-RED-C52E68C0A7F5-PROOF.js';

test('the landed ledger repair and its counterfactual are checked', async () => {
  const context = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
});
