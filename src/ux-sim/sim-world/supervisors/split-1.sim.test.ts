import { expect, test } from 'bun:test';
import { simWorldScenarios } from './split-1.js';

test('SPLIT-1 child behavior: parse result, isolate failure, terminate over-budget child', async () => {
  const events: Array<{ name: string; payload: unknown }> = [];
  const outcome = await simWorldScenarios[0]!.run({
    universeRoot: '/tmp/split-1-sim',
    recorder: { event: (name: string, payload: unknown) => events.push({ name, payload }) },
  } as never);
  expect(outcome).toEqual({ ok: true });
  expect(events).toHaveLength(1);
  expect(events[0]!.name).toBe('split-1.child-behavior');
});
