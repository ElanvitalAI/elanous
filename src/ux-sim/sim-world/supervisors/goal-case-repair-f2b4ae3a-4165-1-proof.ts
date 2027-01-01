// Fleet-wait evidence through the real seat and DSP failure-recording doors.
import { join } from 'node:path';
import { lookAtSeats, type SeatGoal, type SeatRow } from '../../../kit/fleet-conductor/seat-wait.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { liveDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { readFleetLine } from '../../../kit/dispatch/fleet-line.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-F2B4AE3A-4165-1-PROOF', title: 'Held fleet goals are identifiable',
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
      if (!step || step.way !== (repairs ? 'doctor' : 'repair') || JSON.stringify(step.ids) !== '["oldest","middle"]') return fail('repair or doctor lost held action ids');
      if (JSON.stringify(step.heldIds) !== '["oldest","middle"]') return fail('held goal sample is not bounded oldest-first');
      deps.stepForSeats!(step, now);
      deps.stepForSeats!(step, now);
    }
    const rows = failures(root);
    if (rows.length !== 2) return fail('failure deduplication changed');
    const repair = rows.find(row => row.ref === 'fleet-wait:no-detail');
    const doctor = rows.find(row => row.ref === 'fleet-wait:no-detail:after-two-repairs');
    if (repair?.evidence !== '3 goals held, the oldest for 60 minutes: the failure record does not say what went wrong. Held goal IDs: oldest, middle. Hold owner and door: graphs/policies/fleet-conductor.yaml hold_owners.no-detail') return fail('repair evidence differs from the observed facts');
    if (doctor?.evidence !== 'Two repairs for fleet-wait:no-detail were opened and the hold stayed. Read what they changed and why it did not help, then name and fix the real cause. 3 goals held, the oldest for 60 minutes: the failure record does not say what went wrong. Held goal IDs: oldest, middle. Hold owner and door: graphs/policies/fleet-conductor.yaml hold_owners.no-detail') return fail('doctor evidence differs from the observed facts');
    const hostGoals = goals.map(g => ({ ...g, wait: { ...g.wait!, code: 'host-room' } }));
    const first = lookAtSeats(hostGoals, 1, null, policy, now).steps[0];
    if (!first || first.way !== 'first' || JSON.stringify(first.ids) !== '["oldest","middle"]') return fail('first action ids changed');
    deps.stepForSeats!(first, now);
    const line = readFleetLine(join(root, 'loop-agents', 'dsp'), join(root, 'loop-agents', 'fleet-conductor'), now);
    if (JSON.stringify(line.line?.front.map(x => x.id)) !== '["oldest","middle"]') return fail('first action did not write its ids');
    ctx.recorder.event('fleet-wait-evidence', { rows: rows.length });
    return { ok: true };
  },
}];
