import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { runOverflowHotSplit, simWorldScenarios } from './subagent-overflow-hot-split.js';

test('the worker scene records one measured decrease after a full seven-day window', async () => {
  const measured: unknown[] = [];
  const ctx = {
    recorder: { event(channel: string, data: { event: string }) {
      if (channel === 'feature-overlap.hot-split' && data.event === 'measured') measured.push(data);
    } },
  } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(measured).toEqual([expect.objectContaining({
    cell: 'HOT-FILE-SPLIT-SUBAGENT-OVERFLOW-B6C4CF',
    file: 'src/worker/subagent-overflow.ts',
    before: 21.06, after: 3.06, decreased: true,
  })]);
});

test('keeping the same file overlap yields no decrease', () => {
  const { measured } = runOverflowHotSplit(() => {}, false);
  expect(measured).toMatchObject({ before: 21.06, after: 21.06, decreased: false });
});
