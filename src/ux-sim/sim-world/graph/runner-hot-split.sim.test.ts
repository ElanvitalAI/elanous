import { expect, test } from 'bun:test';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { runnerHotSplit } from './runner-hot-split.js';

test('the runner split emits one decreased measurement after seven days', async () => {
  expect(loadSimWorldPack('graph', SIM_WORLD_PACK_ROOT).scenarios).toContainEqual({
    id: 'HOT-FILE-SPLIT-RUNNER-6A0F28',
    module: 'src/ux-sim/sim-world/graph/runner-hot-split.ts',
  });
  const events: Record<string, unknown>[] = [];
  const ctx = {
    recorder: {
      event(channel: string, data: Record<string, unknown>) {
        if (channel === 'feature-overlap.hot-split') events.push(data);
      },
    },
  } as SimWorldScenarioContext;

  expect(await runnerHotSplit.run(ctx)).toEqual({ ok: true });
  expect(events.filter(event => event.event === 'registered')[0]).toMatchObject({
    cell: 'HOT-FILE-SPLIT-RUNNER-6A0F28', weight: 137.61, days: 3,
  });
  expect(events.find(event => event.event === 'registered')?.pairs).toHaveLength(168);
  expect(events.filter(event => event.event === 'measured')).toMatchObject([{
    cell: 'HOT-FILE-SPLIT-RUNNER-6A0F28',
    file: 'src/graph-runner/runner.ts',
    before: 137.61,
    after: 34.44,
    decreased: true,
    at: '2026-12-11T00:00:00.000Z',
  }]);
});
