import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './COREFIX-49244-4.js';

test('only one screen preparation enters the desktop boundary', async () => {
  const context = { recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
});
