import { expect, test } from 'bun:test';
import { simWorldScenarios } from './fu-main-477651eca50aa46d713f-rest-remaining.js';
import type { SimWorldScenarioContext } from '../types.js';

test('usage scene checks both response bodies and the real routing path', async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([{ name: 'usage.shared-collection', data: { calls: 1, responses: 2, appRoutes: 0 } }]);
});
