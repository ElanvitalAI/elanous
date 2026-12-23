import { expect, test } from 'bun:test';
import { simWorldScenarios } from './WIN-DOCTOR-NO-WINGET-FALLBACK.js';
import type { SimWorldScenarioContext } from '../types.js';

test('doctor repairs without winget and rejects corrupt archives', async () => {
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
});
