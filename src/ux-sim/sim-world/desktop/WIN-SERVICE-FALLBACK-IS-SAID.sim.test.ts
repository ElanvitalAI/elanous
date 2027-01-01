import { expect, test } from 'bun:test';
import { simWorldScenarios } from './WIN-SERVICE-FALLBACK-IS-SAID.js';

test('service fallback is visible and diagnostics respect consent', async () => {
  expect(simWorldScenarios).toHaveLength(1);
  expect(await simWorldScenarios[0]!.run({} as never)).toEqual({ ok: true });
});
