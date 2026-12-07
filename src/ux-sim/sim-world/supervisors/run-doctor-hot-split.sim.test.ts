import { expect, test } from 'bun:test';
import { HOT_SPLIT_LOG } from '../../../kit/feature-overlap/hot-split.js';
import { runRunDoctorHotSplit } from './run-doctor-hot-split.js';

test('Run Doctor emits one measured receipt seven days after the split', () => {
  const receipts: unknown[] = [];
  const outcome = runRunDoctorHotSplit({
    event(name, data) {
      if (name === `${HOT_SPLIT_LOG}.measured`) receipts.push(data);
    },
  });
  expect(outcome).toEqual({ ok: true });
  expect(receipts).toEqual([expect.objectContaining({
    cell: 'HOT-FILE-SPLIT-AGENT-C154A4',
    file: 'graphs/loop-agents/run-doctor/agent.yaml',
    at: '2026-12-14T00:00:00.000Z',
    before: 3.19,
    after: 0.89,
    decreased: true,
  })]);
});
