import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-post-land-core-64201-proof.js';

test('ending an owned talk stops its hand without stopping a rejected talk', async () => {
  const context = { seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
});
