import assert from 'node:assert/strict';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import type { FleetFailure } from '../../../kit/fleet-conductor/doctor-triage.js';
import { createBody, liveDeps, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario } from '../types.js';

export async function exercise(root: string, reason: string) {
  const now = Date.parse('2026-12-23T10:43:00Z');
  const card = loadCard('run-doctor'), live = liveDeps(root);
  const failure: FleetFailure = { goal: 'GOAL-REASON', version: '0.4.31', batch: 'batch-2', host: 'worker-a', at: now - 7200000,
    cause: 'no-change', way: 'again', action: 'Find why nothing changed', reason, times: 2, before: [] };
  const deps: RunDoctorDeps = { monotonicNow: () => 0, desk: () => ({ store: fileDeskStore(join(root, 'desk'), () => now), kinds: loadJobKinds(), prs: [] }),
    redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [], inflight: () => false,
    retry: live.retry, diagnoses: live.diagnoses, writeDiagnosis: live.writeDiagnosis, recordRunVisit: live.recordRunVisit,
    retries: live.retries, recordRetry: live.recordRetry, fleet: () => ({ open: [failure], settled: 1, recovered: 0 }), openRepair: live.openRepair };
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const tick = () => tickAgent(card, createBody({ card, stateRoot: root }, deps), { memory, post: () => 1, beat() {}, speak() {}, llm: null }, new Date(now), { clockMs: () => 0 });
  const result = await tick();
  assert.equal(result.error, undefined);
  assert.deepEqual(result.acted, ['run-escalate:goal:GOAL-REASON']);
  const rows = failures(root).filter(r => r.ref === 'fleet-cause:no-change');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.signature, 'no-change');
  assert.ok(rows[0]!.evidence?.includes('goal:GOAL-REASON'));
  assert.ok(rows[0]!.evidence?.includes('no-change'));
  if (reason) assert.ok(rows[0]!.evidence?.includes('Blocked by a missing migration'), 'body reason must survive in repair evidence');
  else assert.equal(rows[0]!.evidence, 'goal:GOAL-REASON · no-change again · batch:batch-2');
  assert.deepEqual((await tick()).acted, []);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-2C8FAA52-4297-1-PROOF', title: 'Repeated fleet repair keeps its body reason',
  async run(ctx) {
    await exercise(join(ctx.universeRoot, 'reason'), 'Blocked by a missing migration');
    await exercise(join(ctx.universeRoot, 'empty'), '');
    ctx.recorder.event('fleet.repair.reason', { checked: 'present and empty' });
    return { ok: true };
  },
}];
