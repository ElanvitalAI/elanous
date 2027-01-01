// W2 exercises the real seat-wait and failure-recording doors in an isolated universe.
import { join } from 'node:path';
import { lookAtSeats, type SeatGoal, type SeatRow } from '../../../kit/fleet-conductor/seat-wait.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { liveDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { simWorldScenarios as previous } from './goal-case-repair-f2b4ae3a-4165-1-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-F2B4AE3A-4165-1-REST-W2',
  title: 'No-detail holds retain observed evidence',
  async run(ctx) {
    const fail = (message: string) => simWorldFailure(message, message);
    // E1: the earlier contract remains an executable, independent check.
    const prior = await previous[0]!.run(ctx);
    if (!prior.ok) return prior;
    const now = new Date('2026-12-23T12:00:00.000Z');
    const policy = { lateMs: 0, settleMs: 1000, restMs: 3600000, idsMax: 2, repairsMax: 2, windowMs: 3600000, gapMs: 60000 };
    const goals: SeatGoal[] = [
      { id: 'one', status: 'verified', wait: { code: 'no-detail', why: 'the failure record does not say what went wrong', at: now.toISOString(), since: '2026-12-23T11:00:00.000Z' } },
      { id: 'two', status: 'verified', wait: { code: 'no-detail', why: 'the failure record does not say what went wrong', at: now.toISOString(), since: '2026-12-23T11:30:00.000Z' } },
    ];
    const root = join(ctx.universeRoot, 'w2');
    const initial = lookAtSeats(goals, 1, null, policy, now);
    for (const repairs of [0, 2]) {
      const last: SeatRow = { ...initial.row, repairs: { 'no-detail': repairs } };
      const step = lookAtSeats(goals, 1, last, policy, now).steps[0];
      if (!step || step.way !== (repairs === 0 ? 'repair' : 'doctor')) return fail('no-detail step missing');
      liveDeps(root).stepForSeats!(step, now);
    }
    const rows = failures(root);
    if (rows.length !== 2) return fail('expected repair and doctor records');
    const repair = rows.find(r => r.ref === 'fleet-wait:no-detail');
    const doctor = rows.find(r => r.ref === 'fleet-wait:no-detail:after-two-repairs');
    if (repair?.evidence !== '2 goals held, the oldest for 60 minutes: the failure record does not say what went wrong. Held goal IDs: one, two. Hold owner and door: graphs/policies/fleet-conductor.yaml hold_owners.no-detail') return fail('repair evidence lost observed facts');
    if (doctor?.evidence !== 'Two repairs for fleet-wait:no-detail were opened and the hold stayed. Read what they changed and why it did not help, then name and fix the real cause. 2 goals held, the oldest for 60 minutes: the failure record does not say what went wrong. Held goal IDs: one, two. Hold owner and door: graphs/policies/fleet-conductor.yaml hold_owners.no-detail') return fail('doctor evidence lost observed facts');
    if ('error' in repair || 'error' in doctor) return fail('failure recording invented an error');
    if (repair.line !== 'Fleet seats are free while goals wait: no-detail' || doctor.line !== 'Two repairs did not end this hold of fleet goals: no-detail') return fail('failure recording invented a diagnostic');
    ctx.recorder.event('no-detail-recorded', { records: rows.length });
    return { ok: true };
  },
}];
