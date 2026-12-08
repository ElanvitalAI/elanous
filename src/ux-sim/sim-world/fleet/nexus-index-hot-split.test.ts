import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './nexus-index-hot-split.js';

test('Nexus split emits one measured receipt for the registered cell after seven days', async () => {
  const events: Array<{ channel: string; data: Readonly<Record<string, unknown>> }> = [];
  const ctx = {
    recorder: { event: (channel: string, data: Readonly<Record<string, unknown>>) => { events.push({ channel, data }); } },
  } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events.filter(({ data }) => data.event === 'measured')).toEqual([{
    channel: 'feature-overlap.hot-split',
    data: expect.objectContaining({
      cell: 'HOT-FILE-SPLIT-INDEX-F491F6', file: 'src/nexus/index.ts',
      before: 9, after: 6, decreased: true,
    }),
  }]);
});
