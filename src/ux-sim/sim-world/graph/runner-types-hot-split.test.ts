import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { replayRunnerTypesHotSplit, simWorldScenarios } from './runner-types-hot-split.js';

test('runner types SimKit scene emits one measured receipt for the board cell', async () => {
  const receipts: Array<{ channel: string; data: { event: string } }> = [];
  const ctx = {
    recorder: { event: (channel: string, data: { event: string }) => { receipts.push({ channel, data }); } },
  } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(receipts.filter(receipt => receipt.data.event === 'measured')).toEqual([{
    channel: 'feature-overlap.hot-split',
    data: expect.objectContaining({
      cell: 'HOT-FILE-SPLIT-RUNNER-TYPES-89D151',
      file: 'src/graph-runner/runner-types.ts',
      before: 4.35, after: 0.65, decreased: true,
    }),
  }]);
});

test('keeping the synthetic edits in the original file produces no decrease', () => {
  const { measured } = replayRunnerTypesHotSplit(() => {}, false);
  expect(measured).toMatchObject({ before: 4.35, after: 4.35, decreased: false });
});
