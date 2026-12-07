import { expect, test } from 'bun:test';
import { runSelfImplementPodHotSplit } from './self-implement-pod-hot-split.js';

test('the pod stage split emits a decreased receipt only after seven days', () => {
  const events: Array<{ name: string; data?: Readonly<Record<string, unknown>> }> = [];
  const outcome = runSelfImplementPodHotSplit({
    event(name, data) {
      events.push({ name, data });
    },
  });

  expect(events).toEqual([
    { name: 'feature-overlap.hot-split.registered', data: expect.objectContaining({
      cell: 'HOT-FILE-SPLIT-SELF-IMPLEMENT-POD-2EE7D5',
      weight: 7.01,
      days: 3,
      pairs: [
        'admission × image',
        'admission × job-spec',
        'credentials × image',
        'credentials × result-parser',
        'job-spec × result-parser',
      ],
    }) },
    { name: 'feature-overlap.hot-split.split', data: expect.objectContaining({
      cell: 'HOT-FILE-SPLIT-SELF-IMPLEMENT-POD-2EE7D5',
      at: '2026-12-04T13:28:02.000Z',
      before: 7.01,
    }) },
    { name: 'feature-overlap.hot-split.measured', data: expect.objectContaining({
      cell: 'HOT-FILE-SPLIT-SELF-IMPLEMENT-POD-2EE7D5',
      file: 'src/task-orchestrator/surfaces/self-implement-pod.ts',
      at: '2026-12-11T13:28:02.000Z',
      before: 7.01,
      after: 0.81,
      decreased: true,
      ok: true,
    }) },
  ]);
  expect(outcome).toEqual({ ok: true });
});
