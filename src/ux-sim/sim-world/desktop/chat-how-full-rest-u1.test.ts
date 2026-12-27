import { expect, test } from 'bun:test';
import { runContextRoomUsageScenario } from './chat-how-full-rest-u1.js';

test('room usage evidence captures the provider and aggregate panel text', async () => {
  const events: Array<{ name: string; data: any }> = [];
  await runContextRoomUsageScenario({ recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
  expect(events).toHaveLength(1);
  expect(events[0]?.name).toBe('chat-how-full.room-usage-breakdown');
  expect(events[0]?.data.consumesRoom.panelText).toContain('alpha');
  expect(events[0]?.data.consumesRoom.panelText).toContain('beta');
  expect(events[0]?.data.aggregate.panelText).toContain('total in:');
  expect(events[0]?.data.aggregate.panelText).toContain('cache hit rate:');
});
