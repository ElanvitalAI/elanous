import { expect, test } from 'bun:test';
import { judgeWorld, observeJudgeProgress } from '../ux-sim/sim-world/supervisors/dsp-tick-budget-resume.js';

test('500 delayed judgments publish partial heartbeats and complete in three wakes', async () => {
  expect(await observeJudgeProgress(1, false)).toMatchObject({
    work: [200, 200, 100], partial: [true, true, false], carry: [300, 100, 0], unique: 500,
  });
});

test('a slow not-signed ledger cannot hold last-tick behind the whole backlog', async () => {
  const w = judgeWorld({ cells: 500, delayedCases: true }); // mission event fixture
  try {
    const first = await w.tick();
    expect(first.partial).toBe(true);
    expect(first.budget.tickSec).toBe(200); // fixture wall minus finish reserve
  } finally { w.dispose(); }
});
