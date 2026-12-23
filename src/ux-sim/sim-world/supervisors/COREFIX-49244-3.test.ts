import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './COREFIX-49244-3.js';

test('stopping at each asynchronous screen boundary', async () => {
  const scene = simWorldScenarios[0]!;
  const context = { recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
  expect(await scene.run(context)).toEqual({ ok: true });
});
