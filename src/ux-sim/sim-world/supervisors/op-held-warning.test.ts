import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './op-held-warning.js';

test('an OP-owned cell can be lent while both World cards report ownership without a veto', async () => {
  const ctx = { recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
});
