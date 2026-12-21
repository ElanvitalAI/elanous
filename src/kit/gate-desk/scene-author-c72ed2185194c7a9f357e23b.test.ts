import { expect, test } from 'bun:test';
import { planScale } from './capacity.js';
import { loadCapacityPolicy, loadJobKinds } from './live.js';
import type { Job } from './index.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/GOAL-GATE-DESK-SCALE-UP-NOT-FOLLOWING-PROOF.js';

test('the supervisor proof is registered', () => {
  expect(simWorldScenarios[0]?.id).toBe('GOAL-GATE-DESK-SCALE-UP-NOT-FOLLOWING-PROOF');
});

test('clock rollback resets the over-target observation before confirming a subsequent tick', () => {
  const now = Date.parse('2026-12-18T08:33:00Z');
  const at = new Date(now - 20 * 60_000).toISOString();
  const jobs: Job[] = Array.from({ length: 31 }, (_, n) => ({ schema: 1, key: String(n), kind: 'pregate-light', by: 'SIM', params: {}, status: 'queued', attempt: 0, submittedAt: at, queuedAt: at, updatedAt: at }));
  const input = { jobs, kinds: loadJobKinds(), policy: loadCapacityPolicy(), room: { pregate: 5 }, rows: [], nowMs: now };
  const first = planScale({ ...input, state: { lanes: { pregate: { overSince: now + 60_000, emptySince: null } } } });
  expect(first.state.lanes.pregate?.overSince).toBe(now);
  expect(first.requests).toHaveLength(0);
  const second = planScale({ ...input, state: first.state, nowMs: now + 60_000 });
  expect(second.requests.some(r => r.lane === 'pregate' && r.kind === 'scale-up')).toBe(true);
});
