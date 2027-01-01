// GOAL-CASE-REPAIR-8EC85858-4058-1-PROOF — Unnamed fleet outcomes retain evidence, retry once when carded, and escalate without false repetition.
// The conductor and RUN-DOCTOR are real; only the ledger, clock, desk and inbox live in this scenario universe.
import { recordFailure, failures, type Report } from '../../../kit/failure-inbox/index.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { fleetFailures, type FleetFailure } from '../../../kit/fleet-conductor/doctor-triage.js';
import type { BatchRow, GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { BodyCtx } from '../../../loop-agent/runtime.js';
import type { RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { repairQueue } from '../../../kit/elan-organ/run-repair.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const reasonA = 'worker exited before the body wrote its result';
const reasonB = 'host returned an empty envelope';
const reasonCarded = 'single transient unnamed failure on carded goal';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-8EC85858-4058-1-PROOF',
  title: 'Unnamed fleet outcomes retain evidence, retry once when carded, and escalate without false repetition',
  async run(ctx) {
    const startLimitBatches = [
      { id: 'batch-8ec-a', host: 'fleet-host-a', goal: 'goal-8ec-a', reason: reasonA },
      { id: 'batch-8ec-b', host: 'fleet-host-b', goal: 'goal-8ec-b', reason: reasonB },
    ].map(x => ({
      id: x.id, host: x.host, goals: [x.goal], at: new Date(NOW - 60_000).toISOString(), finishedAt: new Date(NOW - 60_000).toISOString(),
      state: 'ended', executionPath: 'capsule', account: null,
      outcomes: [{ goal: x.goal, class: 'agent-fail', action: 'retry', reason: x.reason }],
    })) as unknown as BatchRow[];
    const cardedBatch = {
      id: 'batch-8ec-c', host: 'fleet-host-c', goals: ['goal-8ec-c'], at: new Date(NOW - 60_000).toISOString(), finishedAt: new Date(NOW - 60_000).toISOString(),
      state: 'ended', executionPath: 'capsule', account: null,
      outcomes: [{ goal: 'goal-8ec-c', class: 'agent-fail', action: 'retry', reason: reasonCarded }],
    } as unknown as BatchRow;
    const batches = [...startLimitBatches, cardedBatch];
    const startLimitGoals = startLimitBatches.map(batch => ({
      id: batch.goals[0]!, version: '0.4.31', status: 'verified', route: 'goal', batch: batch.id,
      wait: { code: 'again-cause', since: new Date(NOW - 30_000).toISOString() },
    })) as unknown as GoalRow[];
    const cardedGoal = {
      id: 'goal-8ec-c', version: '0.4.31', status: 'carded', route: 'goal', batch: cardedBatch.id,
      progressAt: new Date(NOW - 60_000).toISOString(),
    } as unknown as GoalRow;
    const goals = [...startLimitGoals, cardedGoal];
    const goalMap = Object.fromEntries(goals.map(g => [g.id, g]));
    const batchMap = Object.fromEntries(batches.map(b => [b.id, b]));
    const reading = fleetFailures(goalMap, batchMap, { now: NOW, windowMs: 24 * 3600_000, settleMs: 0, waitMs: 0 });
    const holds = reading.open.filter(f => f.startLimit);
    const carded = reading.open.filter(f => !f.startLimit);
    if (holds.length !== 2 || holds.some(f => f.cause !== 'unnamed' || f.times !== 1 || !f.startLimit || f.way !== null))
      return simWorldFailure(`triage expected two unnamed start-limit holds with observed count 1: ${JSON.stringify(holds)}`);
    if (carded.length !== 1 || carded[0]!.goal !== 'goal-8ec-c' || carded[0]!.cause !== 'unnamed' || carded[0]!.way !== 'again' || carded[0]!.times !== 1)
      return simWorldFailure(`triage expected one carded unnamed failure with way=again and times=1: ${JSON.stringify(carded)}`);

    const store = fileDeskStore(`${ctx.universeRoot}/desk`);
    const reports: { line: string; report: Report }[] = [];
    const sent: FleetFailure[] = [];
    const deps = {
      desk: () => ({ store, kinds: loadJobKinds(), prs: [] }),
      retries: () => [],
      sendGoal: (f: FleetFailure) => sent.push(f),
      openRepair: (line: string, report: Report) => { reports.push({ line, report }); recordFailure(line, report, ctx.universeRoot, NOW); },
    } as unknown as RunDoctorDeps;
    const card = loadCard('run-doctor');
    const state = fileAgentMemory(ctx.universeRoot, card.id, card.supervisor).readState();
    const bodyCtx = { now: new Date(NOW), card, state, recall: null, level: 'L1' } as BodyCtx;
    const queue = repairQueue(ctx.universeRoot, deps);
    const pending = queue.select(bodyCtx, [], [], undefined, () => ({ kind: 'unknown' }) as never, new Map(), new Map(), 24 * 3600_000, [], () => false, reading.open, 2);
    for (const item of pending) queue.run(item.action, item.target, bodyCtx);
    const inbox = [...failures(ctx.universeRoot).values()];
    ctx.recorder.event('unnamed-repair-intake', { pending: pending.length, sent: sent.length, reports: reports.length, inbox: inbox.length });

    if (pending.length !== 3 || sent.length !== 1 || sent[0]!.goal !== 'goal-8ec-c' || reports.length !== 2 || inbox.length !== 2)
      return simWorldFailure(`unnamed outcomes did not route 1 carded retry + 2 repair reports: pending=${pending.length} sent=${sent.length} reports=${reports.length} inbox=${inbox.length}`);
    for (const { line, report } of reports) {
      if (!report.evidence?.includes('cause=unnamed') || line.includes('twice with the same cause') || report.signature === 'unnamed')
        return simWorldFailure(`unknown cause was described as a confirmed repetition: ${line} / ${JSON.stringify(report)}`);
    }
    const evidence = reports.map(r => r.report.evidence ?? '').join('\n');
    if (![reasonA, reasonB, 'goal=goal-8ec-a', 'batch=batch-8ec-a', 'host=fleet-host-a', 'goal=goal-8ec-b', 'batch=batch-8ec-b', 'host=fleet-host-b'].every(l => evidence.includes(l)))
      return simWorldFailure(`repair evidence lost original reason or identifier: ${evidence}`);
    return { ok: true };
  },
}];
