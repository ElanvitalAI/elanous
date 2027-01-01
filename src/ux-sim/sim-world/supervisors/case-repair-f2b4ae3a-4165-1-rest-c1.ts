import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodePlace, noDetailHoldReason, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { lookAtSeats, type SeatGoal, type SeatRow } from '../../../kit/fleet-conductor/seat-wait.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { liveDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { world } from './goal-fleet-host-multi-batch-proof.js';
import { simWorldScenarios as previous } from './goal-case-repair-f2b4ae3a-4165-1-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-F2B4AE3A-4165-1-REST-C1', title: 'No-detail holds identify their goals',
  async run(ctx) {
    const fail = (message: string) => simWorldFailure(message, message);
    {
    const w = world(ctx, 'no-detail', { goals: 2 });
    const ledger = readLedger(w.d);
    for (const g of Object.values(ledger.goals)) g.files = ['src/example.ts'];
    writeFileSync(join(w.d.dir, 'ledger.json'), JSON.stringify(ledger));
    const d = { ...w.d, ports: { ...w.d.ports, failureFacts: () => new Map([
      ['a', { status: 'open', line: '', evidence: '{}', goalId: 'CELL-0' }],
      ['b', { status: 'open', line: '', evidence: '{}', goalId: 'CELL-1' }],
    ]) } };
    const placed = nodePlace(d);
    const holds = placed.holds as Array<{ code: string; why: string }>;
    if (holds.find(h => h.code === 'no-detail')?.why !== 'No failure detail: the evidence only names the instance. Report again with the error text or a log line. Affected goal IDs: CELL-0, CELL-1') return fail(`C1 aggregate no-detail reason lost held goal ids: ${JSON.stringify(holds)}`);
    const goals = Object.values(readLedger(d).goals);
    const first = goals.find(g => g.id === 'CELL-0');
    if (first?.wait?.why !== 'No failure detail: the evidence only names the instance. Report again with the error text or a log line. Affected goal IDs: CELL-0') return fail(`C1 no-detail reason: ${first?.wait?.why}`);
    if (goals.find(g => g.id === 'CELL-1')?.wait?.why !== 'No failure detail: the evidence only names the instance. Report again with the error text or a log line. Affected goal IDs: CELL-1') return fail('C1 second goal reason missing');
    const now = new Date('2026-12-11T14:00:00.000Z');
    const policy = { lateMs: 0, settleMs: 1000, restMs: 3600000, idsMax: 2, repairsMax: 2, windowMs: 3600000, gapMs: 60000 };
    const initial = lookAtSeats(goals, 1, null, policy, now);
    const root = join(ctx.universeRoot, 'real-placement-evidence');
    const deps = liveDeps(root);
    for (const repairs of [0, 2]) {
      const last: SeatRow = { ...initial.row, repairs: { 'no-detail': repairs } };
      const step = lookAtSeats(goals, 1, last, policy, now).steps[0];
      if (step?.way !== (repairs === 0 ? 'repair' : 'doctor')) return fail('U1 repair or doctor missing');
      if (JSON.stringify(step.ids) !== '["CELL-0","CELL-1"]') return fail(`U1 held action ids: ${JSON.stringify(step.ids)}`);
      if (JSON.stringify(step.heldIds) !== '["CELL-0","CELL-1"]') return fail('E1 held evidence ids changed');
      deps.stepForSeats!(step, now);
      deps.stepForSeats!(step, now);
    }
    const recorded = failures(root);
    if (recorded.length !== 2) return fail('E1 repair and doctor failure records were not deduplicated');
    for (const ref of ['fleet-wait:no-detail', 'fleet-wait:no-detail:after-two-repairs']) {
      const evidence = recorded.find(row => row.ref === ref)?.evidence;
      if (!evidence?.includes('Held goal IDs: CELL-0, CELL-1. Hold owner and door: graphs/policies/fleet-conductor.yaml hold_owners.no-detail')) return fail(`E1 recorded evidence missing held ids or owner: ${ref}`);
    }
    const prior = await previous[0]!.run(ctx);
    if (!prior.ok) return prior;
    ctx.recorder.event('no-detail-held-goals', { count: 2 });
    }
    {
    const now = new Date('2026-12-23T12:00:00.000Z');
    const policy = { lateMs: 0, settleMs: 1000, restMs: 3600000, idsMax: 2, repairsMax: 2, windowMs: 3600000, gapMs: 60000 };
    const reason = 'No failure detail: the evidence only names the instance. Report again with the error text or a log line. Affected goal IDs: oldest, middle';
    if (noDetailHoldReason(['oldest', 'middle']) !== reason) return fail('no-detail hold reason does not name the affected goals');
    const goals: SeatGoal[] = ['young', 'oldest', 'middle'].map((id, i) => ({ id, status: 'verified', wait: { code: 'no-detail', why: reason, at: now.toISOString(), since: ['2026-12-23T11:50:00.000Z', '2026-12-23T11:00:00.000Z', '2026-12-23T11:30:00.000Z'][i]! } }));
    const root = join(ctx.universeRoot, 'fleet');
    const deps = liveDeps(root);
    for (const repairs of [0, 2]) {
      const initial = lookAtSeats(goals, 1, null, policy, now);
      const last: SeatRow = { ...initial.row, repairs: { 'no-detail': repairs } };
      const step = lookAtSeats(goals, 1, last, policy, now).steps[0];
      if (!step || step.way !== (repairs ? 'doctor' : 'repair')) return fail('repair or doctor step is missing');
      if (JSON.stringify(step.ids) !== '["oldest","middle"]') return fail('repair or doctor lost held goal IDs');
      if (JSON.stringify(step.heldIds) !== '["oldest","middle"]') return fail('repair or doctor lost held goal evidence IDs');
      if (step.why !== reason) return fail('repair or doctor lost the specific no-detail reason');
      deps.stepForSeats!(step, now);
    }
    const rows = failures(root);
    if (rows.length !== 2) return fail('repair and doctor failure records were not deduplicated');
    const repair = rows.find(row => row.ref === 'fleet-wait:no-detail');
    const doctor = rows.find(row => row.ref === 'fleet-wait:no-detail:after-two-repairs');
    const repairEvidence = `3 goals held, the oldest for 60 minutes: ${reason}. Held goal IDs: oldest, middle. Hold owner and door: graphs/policies/fleet-conductor.yaml hold_owners.no-detail`;
    const doctorEvidence = `Two repairs for fleet-wait:no-detail were opened and the hold stayed. Read what they changed and why it did not help, then name and fix the real cause. ${repairEvidence}`;
    if (repair?.evidence !== repairEvidence) return fail('repair evidence does not retain the specific reason and IDs');
    if (doctor?.evidence !== doctorEvidence) return fail('doctor evidence does not retain the specific reason and IDs');
    ctx.recorder.event('case-repair-f2b4ae3a-4165-1-rest-c1', { rows: rows.length, ids: ['oldest', 'middle'], reason });
    }
    return { ok: true };
  },
}];
