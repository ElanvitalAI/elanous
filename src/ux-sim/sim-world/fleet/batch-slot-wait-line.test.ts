import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './batch-slot-wait-line.js';

test('slot wait scene records remeasurements and preserves batch outcomes', async () => {
  const events: Array<{ kind: string; facts: unknown }> = [];
  const context = { recorder: { event: (kind: string, facts: unknown) => events.push({ kind, facts }) } } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios[0]?.id).toBe('BATCH-SLOT-WAIT-LINE');
  expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
  expect(events).toHaveLength(1);
  expect(events[0]?.kind).toBe('fleet.slot-wait');
});
