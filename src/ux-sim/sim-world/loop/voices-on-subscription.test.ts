import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './voices-on-subscription.js';

test('VOICES-ON-SUBSCRIPTION · no paid call from the fifteen, one facts-only reply when every subscription is out', async () => {
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
});
