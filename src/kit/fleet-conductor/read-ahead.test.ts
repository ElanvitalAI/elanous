// 출처: 내부 문서 `DISPATCH-LINE` — 2026-12-28 01:03 fc-202612271601-122593 was called dead 7 s after its launch, by an answer from before it.
import { expect, test } from 'bun:test';
import type { BatchRow } from './graph-nodes.js';
import { batchAhead, batchSteps, readAhead } from './read-ahead.js';

const row = (over: Partial<BatchRow> = {}): BatchRow => ({ id: 'fc-1', host: 'spot-a', at: '2026-12-27T16:01:19.873Z', state: 'placed', goals: ['G'], executionPath: 'subagent', ...over }) as BatchRow;
const one = { perHost: 1, budgetSec: 5 }; // 출처: 내부 문서 `DISPATCH-LINE`
const nothingThere = async () => ({ status: 0, stdout: 'FLEET_BATCH_DIED prelaunch\n' });
const ask = (b: BatchRow, during?: () => void) => readAhead([b], one, async () => { during?.(); return nothingThere(); },
  x => ({ kind: 'batch', steps: batchSteps(`~/fleet-work/${x.id}`, x.id) }));

test('a body that is still being launched is not asked ahead', async () => {
  let asked = 0;
  const ahead = await ask(row({ launching: { id: 'T1', at: '2026-12-27T16:01:20.000Z' } as never }), () => { asked++; });
  expect(asked).toBe(0);
  expect(batchAhead(ahead, row())).toBeUndefined();
});

test('an answer from another state of the launch is not used', async () => {
  const ahead = await ask(row());
  expect(batchAhead(ahead, row())).toEqual({ died: 'prelaunch' });
  expect(batchAhead(ahead, row({ launching: { id: 'T2', at: '2026-12-27T16:05:00.000Z' } as never }))).toBeUndefined();
});
