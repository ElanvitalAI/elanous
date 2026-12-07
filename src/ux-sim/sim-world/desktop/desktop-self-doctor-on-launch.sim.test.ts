import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './desktop-self-doctor-on-launch.js';

test('desktop diagnostics are read-only until the user clicks Wake daemon', async () => {
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
});
