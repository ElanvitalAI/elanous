import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FLEET-PLACEMENT-VIA-ACTION-DOOR-PROOF.js';

test('the fleet graph uses live action placement on every batch', async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event: (_: string, row: unknown) => events.push(row) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(7);
});
