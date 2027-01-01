import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './play-buttons-only-for-the-operator.js';

test('separate customer and operator sessions preserve the operator edit on reopening', async () => {
  const events: Array<{ name: string; data: any }> = [];
  const ctx = { recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } };
  const result = await simWorldScenarios[0]!.run(ctx as unknown as SimWorldScenarioContext);
  expect(result).toEqual({ ok: true });
  expect(events.find((event) => event.name === 'graph.play-operator.sessions')?.data.sessions).toEqual([
    { graph: 'weave-play-demo', play: 0 },
    { graph: 'weave-play-demo', play: 1 },
  ]);
  expect(events.find((event) => event.name === 'graph.play-operator.sessions')?.data.saves).toHaveLength(1);
  expect(events.find((event) => event.name === 'graph.play-operator.reopened')?.data.reopened).toEqual({
    graph: 'weave-play-demo', edited: 1, old: 0, intake: 1, review: 1,
  });
}, 20_000);
