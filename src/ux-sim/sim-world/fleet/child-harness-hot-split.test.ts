import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { runChildHarnessHotSplit, simWorldScenarios } from './child-harness-hot-split.js';

test('SimKit records the board cell measurement once after the seven-day window', async () => {
  const receipts: Array<{ channel: string; data: unknown }> = [];
  const ctx = {
    recorder: { event: (channel: string, data: unknown) => { receipts.push({ channel, data }); } },
  } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(receipts.filter(receipt => (receipt.data as { event: string }).event === 'measured')).toEqual([
    { channel: 'feature-overlap.hot-split', data: expect.objectContaining({ before: 2.48, after: 0.88, decreased: true }) },
  ]);
});

test('unchanged feature routing produces a measured result with no decrease', () => {
  const { measured } = runChildHarnessHotSplit(() => {}, false);
  expect(measured).toMatchObject({ before: 2.48, after: 2.48, decreased: false });
});
