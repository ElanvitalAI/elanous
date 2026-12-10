import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { runAgentYamlHotSplit, simWorldScenarios } from './agent-yaml-hot-split.js';

test('the agent YAML cell emits one measured decrease after seven days', async () => {
  const receipts: Array<{ channel: string; data: { event: string } }> = [];
  const ctx = {
    recorder: { event: (channel: string, data: { event: string }) => { receipts.push({ channel, data }); } },
  } as SimWorldScenarioContext;

  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(receipts.filter(receipt => receipt.data.event === 'measured')).toEqual([
    { channel: 'feature-overlap.hot-split', data: expect.objectContaining({
      cell: 'HOT-FILE-SPLIT-AGENT-YAML-EBF45A', file: 'src/loop-agent/v3/agent-yaml.ts',
      before: 18.28, after: 13.08, decreased: true,
    }) },
  ]);
  expect(runAgentYamlHotSplit(() => {}, false).measured).toMatchObject({
    before: 18.28, after: 18.28, decreased: false,
  });
});
