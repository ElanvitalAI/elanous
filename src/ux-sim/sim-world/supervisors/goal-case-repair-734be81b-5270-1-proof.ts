import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fleetFailures } from '../../../kit/fleet-conductor/doctor-triage.js';
import type { BatchRow, GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairQueue } from '../../../kit/elan-organ/run-repair.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import type { SimWorldScenario } from '../types.js';

export function exercise(root: string, reason = 'compiler waited for a locked artifact') {
  const now = new Date('2026-12-26T12:00:00Z');
  const goal = 'goal-distinctive-5270';
  const outcome = { goal, class: 'failed', cause: 'body-time-limit', reason, action: 'retry' };
  const batches = {
    'batch-first': { id: 'batch-first', host: 'host-a', at: '2026-12-26T10:00:00Z', outcomes: [outcome] },
    'batch-latest-5270': { id: 'batch-latest-5270', host: 'host-b', at: '2026-12-26T11:00:00Z', outcomes: [outcome] },
  } as unknown as Record<string, BatchRow>;
  const goals = { [goal]: { id: goal, version: 'v1', status: 'carded', route: 'goal', batch: 'batch-latest-5270', doctored: [{ cause: 'body-time-limit', way: 'partial' }] } } as unknown as Record<string, GoalRow>;
  const fleet = fleetFailures(goals, batches, { now: now.getTime(), windowMs: 86400000, settleMs: 0, waitMs: 0 }).open;
  assert.equal(fleet.length, 1);
  assert.equal(fleet[0]!.times, 2);
  const card = loadCard('run-doctor');
  const state = fileAgentMemory(root, card.id, card.supervisor).readState();
  const ctx = { now, card, state, recall: null, level: 'L1' as const };
  const unexpected = (): never => { throw new Error('unexpected doctor dependency'); };
  const deps: RunDoctorDeps = {
    desk: () => ({ store: fileDeskStore(join(root, 'desk')), kinds: loadJobKinds(), prs: [] }),
    retries: () => [],
    openRepair: (line, report, at) => { recordFailure(line, report, root, at.getTime()); },
    redGates: unexpected, greens: unexpected, failedRuns: unexpected, hosts: unexpected,
    inflight: unexpected, diagnoses: unexpected, writeDiagnosis: unexpected,
    recordRunVisit: unexpected, retry: unexpected, recordRetry: unexpected,
  };
  const queue = repairQueue(root, deps);
  const planned = queue.select(ctx, [], [], undefined, () => { throw new Error('unexpected diagnosis'); }, new Map(), new Map(), 0, [], () => false, fleet, 3);
  assert.equal(planned.length, 1);
  const result = queue.run(planned[0]!.action, planned[0]!.target, ctx);
  assert.equal(result.ok, true, result.line);
  const rows = failures(root);
  assert.equal(rows.length, 1);
  const row = rows[0]!;
  assert.equal(row.signature, 'body-time-limit');
  assert.match(row.evidence ?? '', /goal-distinctive-5270/);
  assert.match(row.evidence ?? '', /batch-latest-5270/);
  if (reason) assert.match(row.evidence ?? '', /compiler waited for a locked artifact/);
  else assert.doesNotMatch(row.evidence ?? '', /outcome reason:/);
  assert.doesNotMatch(row.done ?? '', /fault of the fleet itself/);
  for (const next of [queue, repairQueue(root, deps)]) {
    assert.equal(next.select(ctx, [], [], undefined, () => { throw new Error('unexpected diagnosis'); }, new Map(), new Map(), 0, [], () => false, fleet, 3).length, 0);
  }
  assert.equal(failures(root).length, 1);
  return row;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-734BE81B-5270-1-PROOF', title: 'Repeated fleet outcome preserves investigation details',
  async run(ctx) {
    try { exercise(ctx.universeRoot); ctx.recorder.event('fleet-report-preserved', { ok: true }); return { ok: true }; }
    catch (error) { return { ok: false, reason: 'fleet report preserves outcome details', diff: String(error) }; }
  },
}];
