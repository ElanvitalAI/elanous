// Synthetic fleet observations through the real seat decision and failure inbox doors.
import { join } from 'node:path';
import { lookAtSeats, type SeatGoal, type SeatRow } from '../../../kit/fleet-conductor/seat-wait.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { liveDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-F2B4AE3A7D48CEA37370-4165-PROOF',
  title: 'Fleet wait repair and diagnosis retain held goal evidence',
  async run(ctx) {
    const fail = (message: string) => simWorldFailure(message, message);
    const now = new Date('2026-12-23T12:00:00.000Z');
    const policy = { lateMs: 0, settleMs: 1000, restMs: 3600000, idsMax: 2, repairsMax: 2, windowMs: 3600000, gapMs: 60000 };
    const goals: SeatGoal[] = ['young', 'oldest', 'middle'].map((id, i) => ({ id, status: 'verified', wait: { code: 'no-detail', why: 'the failure record does not say what went wrong', at: now.toISOString(), since: ['2026-12-23T11:50:00.000Z', '2026-12-23T11:00:00.000Z', '2026-12-23T11:30:00.000Z'][i]! } }));
    const root = join(ctx.universeRoot, 'fleet');
    const deps = liveDeps(root);
    for (const repairs of [0, 2]) {
      const initial = lookAtSeats(goals, 1, null, policy, now);
      const last: SeatRow = { ...initial.row, repairs: { 'no-detail': repairs } };
      const step = lookAtSeats(goals, 1, last, policy, now).steps[0];
      ctx.recorder.event('seat-decision', { repairs, step });
      if (!step || step.way !== (repairs === 0 ? 'repair' : 'doctor')) return fail('wrong repair or doctor decision');
      if (JSON.stringify(step.ids) !== '["oldest","middle"]' || JSON.stringify(step.heldIds) !== '["oldest","middle"]') return fail('held goal ids are not bounded oldest-first');
      deps.stepForSeats!(step, now);
      deps.stepForSeats!(step, now);
    }
    const rows = failures(root);
    ctx.recorder.event('failure-inbox', { rows });
    if (rows.length !== 2) return fail('repeated steps did not deduplicate');
    if (rows.find(r => r.ref === 'fleet-wait:no-detail')?.evidence !== '3 goals held, the oldest for 60 minutes: the failure record does not say what went wrong. Held goal IDs: oldest, middle. Hold owner and door: graphs/policies/fleet-conductor.yaml hold_owners.no-detail') return fail('repair evidence lacks held goal detail');
    if (rows.find(r => r.ref === 'fleet-wait:no-detail:after-two-repairs')?.evidence !== 'Two repairs for fleet-wait:no-detail were opened and the hold stayed. Read what they changed and why it did not help, then name and fix the real cause. 3 goals held, the oldest for 60 minutes: the failure record does not say what went wrong. Held goal IDs: oldest, middle. Hold owner and door: graphs/policies/fleet-conductor.yaml hold_owners.no-detail') return fail('doctor evidence lacks held goal detail');
    if (lookAtSeats([], 1, null, policy, now).steps.length !== 0 || lookAtSeats(goals, null, null, policy, now).steps.length !== 0) return fail('empty or unknown seats produced a step');
    if (JSON.stringify(lookAtSeats(goals, 1, null, { ...policy, idsMax: 0 }, now).steps[0]?.heldIds) !== '[]') return fail('zero id cap was not respected');
    return { ok: true };
  },
}];
