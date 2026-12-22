import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-COEVO-DAILY-PROMO-VIDEO-PROOF.js';

for (const scenario of simWorldScenarios) test(scenario.id, async () => {
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await scenario.run(ctx)).toEqual({ ok: true });
});
