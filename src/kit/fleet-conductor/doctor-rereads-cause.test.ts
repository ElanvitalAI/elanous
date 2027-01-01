import { expect, test } from 'bun:test';
import { fleetFailures } from './doctor-triage.js';
import type { BatchRow, GoalRow } from './graph-nodes.js';

const now = Date.parse('2026-12-23T07:00:00.000Z');
const at = '2026-12-23T06:00:00.000Z';
const read = (status: string, reason: string, cause = 'unnamed') => {
  const batch = { id: 'b', host: 'pad-1', at, finishedAt: at, state: 'harvested', goals: ['g'], outcomes: [{ goal: 'g', class: 'agent-fail', cause, reason }] } as unknown as BatchRow;
  const goal = { id: 'g', version: 'sim', route: 'goal', batch: 'b', host: 'pad-1', status, ...(status === 'autopsy' ? { wait: { code: 'cause-unnamed', since: at } } : status === 'verified' ? { wait: { code: 'again-cause', since: at } } : {}) } as unknown as GoalRow;
  return fleetFailures({ g: goal }, { b: batch }, { now, windowMs: 86400000, settleMs: 0, waitMs: 0 }).open[0];
};

test('old unnamed outcomes are reread for every doctor entry without naming unknown evidence', () => {
  for (const status of ['carded', 'autopsy', 'verified']) {
    expect(read(status, 'Relay requires checkpoint recovery: Error: handed over too often (compactions); a heavier body should continue')).toMatchObject({ cause: 'relay-checkpoint-exhausted', way: 'partial' });
    expect(read(status, 'index.lock\': File exists')).toMatchObject({ cause: 'checkout-race', way: 'again' });
  }
  expect(read('autopsy', 'unknown')).toMatchObject({ cause: 'unnamed', unknown: true, way: null });
  expect(read('autopsy', '')).toMatchObject({ cause: 'unnamed', unknown: true, way: null });
  expect(read('carded', 'index.lock\': File exists', 'previously-diagnosed')).toMatchObject({ cause: 'previously-diagnosed' });
});
