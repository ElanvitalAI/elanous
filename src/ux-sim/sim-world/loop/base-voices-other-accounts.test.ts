import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './base-voices-other-accounts.js';

test('BASE-VOICES-ASK-THE-OTHER-ACCOUNTS · most room first, a full one passed over, none left = nothing asked', async () => {
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
});
