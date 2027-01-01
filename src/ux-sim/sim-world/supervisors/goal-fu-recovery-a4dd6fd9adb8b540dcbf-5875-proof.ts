import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { lookAtSeats, type SeatRow } from '../../../kit/fleet-conductor/seat-wait.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { liveDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { world } from './goal-fleet-host-multi-batch-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-A4DD6FD9ADB8B540DCBF-5875-PROOF',
  title: 'No-detail holds identify affected goals after two repairs',
  async run(ctx) {
    const fail = (reason: string) => simWorldFailure(reason, reason);
    const w = world(ctx, 'five-no-detail', { goals: 5 });
    const ledger = readLedger(w.d);
    for (const g of Object.values(ledger.goals)) g.files = ['src/example.ts'];
    writeFileSync(join(w.d.dir, 'ledger.json'), JSON.stringify(ledger));
    const facts = new Map(Array.from({ length: 5 }, (_, i) => [`row-${i}`, { status: 'open', line: '', evidence: '{}', goalId: `CELL-${i}` }]));
    const d = { ...w.d, ports: { ...w.d.ports, failureFacts: () => facts } };
    const placed = nodePlace(d);
    const holds = placed.holds as Array<{ code: string; why: string; goals: number }>;
    const hold = holds.find(h => h.code === 'no-detail');
    if (hold?.goals !== 5 || hold.why !== 'No failure detail: the evidence only names the instance. Report again with the error text or a log line. Affected goal IDs: CELL-0, CELL-1, CELL-2, CELL-3, CELL-4') return fail(`C1 aggregate hold differs: ${JSON.stringify(hold)}`);
    const goals = Object.values(readLedger(d).goals);
    if (goals[0]?.wait?.why !== 'No failure detail: the evidence only names the instance. Report again with the error text or a log line. Affected goal IDs: CELL-0') return fail(`E1 individual hold differs: ${goals[0]?.wait?.why}`);
    const now = new Date('2026-12-12T01:39:00.000Z');
    const policy = { lateMs: 0, settleMs: 1000, restMs: 3600000, idsMax: 5, repairsMax: 2, windowMs: 3600000, gapMs: 60000 };
    const initial = lookAtSeats(goals, 1, null, policy, now);
    const last: SeatRow = { ...initial.row, repairs: { 'no-detail': 2 } };
    const step = lookAtSeats(goals, 1, last, policy, now).steps[0];
    if (step?.way !== 'doctor' || step.count !== 5 || step.oldestMin !== 759) return fail(`U1 doctor step differs: ${JSON.stringify(step)}`);
    if (JSON.stringify(step.heldIds) !== '["CELL-0","CELL-1","CELL-2","CELL-3","CELL-4"]') return fail('U1 doctor lost held goal IDs');
    const root = join(ctx.universeRoot, 'doctor');
    const deps = liveDeps(root);
    deps.stepForSeats!(step, now);
    deps.stepForSeats!(step, now);
    const rows = failures(root);
    if (rows.length !== 1 || rows[0]?.ref !== 'fleet-wait:no-detail:after-two-repairs') return fail('U1 doctor record missing or duplicated');
    if (!rows[0]?.evidence?.includes('Held goal IDs: CELL-0, CELL-1, CELL-2, CELL-3, CELL-4.')) return fail('U1 doctor record does not identify held goals');
    ctx.recorder.event('five-held-after-two-repairs', { count: 5 });
    return { ok: true };
  },
}];
