import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FLEET-BATCH-HQ-IDENTITY-REFUSE-PROOF.js';

test('fleet batch launches on unknown workers and protects the declared HQ', async () => {
  const events: string[] = [];
  const ctx = { recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(4);
});
