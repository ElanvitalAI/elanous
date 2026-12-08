import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { measureLlmDetectSplit, simWorldScenarios } from './llm-detect-hot-split.js';

test('SimKit emits one measured receipt after seven days', async () => {
  const receipts: Array<{ channel: string; data: unknown }> = [];
  const ctx = {
    recorder: { event: (channel: string, data: unknown) => { receipts.push({ channel, data }); } },
  } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(receipts.filter(({ data }) => (data as { event: string }).event === 'measured')).toEqual([
    { channel: 'feature-overlap.hot-split', data: expect.objectContaining({
      cell: 'HOT-FILE-SPLIT-LLM-DETECT-CLI-A58220', before: 12.81, after: 4.2, decreased: true,
    }) },
  ]);
});

test('keeping all pairs on the detection file yields no decrease', () => {
  const { measured } = measureLlmDetectSplit(() => {}, false);
  expect(measured).toMatchObject({ before: 12.81, after: 12.81, decreased: false });
});
