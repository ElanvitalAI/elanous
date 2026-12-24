import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GREEN-SEAT-GOAL-CONTINUE-SWITCH-ISOLATION.js';

test('seat goal continuation remains isolated', async () => {
  const ctx = { recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
});
