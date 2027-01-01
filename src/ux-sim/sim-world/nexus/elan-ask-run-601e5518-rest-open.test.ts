import { expect, test } from 'bun:test';
import { simWorldScenarios } from './ELAN-ASK-RUN-601E5518-7273-4588-89A8-DD58D040AB91-1-REST-OPEN.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the entry checks mission events and the real sender without claiming lifecycle recovery', async () => {
  const events: Array<{ name: string; data: unknown }> = [];
  const ctx = { recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as unknown as SimWorldScenarioContext;
  const result = await simWorldScenarios[0]!.run(ctx);
  expect(events).toEqual([
    { name: 'mission-turn-events', data: { phases: ['start', 'end'] } },
    { name: 'activity-push', data: { sent: 3, dead: 1 } },
    { name: 'activity-push-transport', data: { requests: 4, dead: 'gone', unavailable: 'failed', alertTopicPreserved: true } },
  ]);
  expect(result.ok).toBe(false);
});
