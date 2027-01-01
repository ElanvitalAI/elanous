import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { takeGoalQueue } from '../../../kit/fleet-conductor/goal-queue.js';
import type { Row } from '../../../kit/fleet-conductor/external-goal.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { createBody, liveDeps, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-23T10:43:00Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

/** Run the doctor against a conductor ledger, keeping only the claim evidence device fake. */
export async function proveRepeatedDone(root: string): Promise<void> {
  const dir = agentHome(root, 'fleet-conductor');
  const goals: Record<string, Row> = {};
  const batches: Record<string, unknown> = {};
  for (const [id, cause] of [['ACCEPT', 'main-already-green'], ['REJECT', 'main-already-green'], ['RETRY', 'no-answer']] as const) {
    for (const [n, min] of [[1, 180], [2, 120]] as const) {
      const batch = `${id}-${n}`;
      batches[batch] = { id: batch, host: 'body-host', at: ago(min + 20), finishedAt: ago(min), state: 'harvested', goals: [id], outcomes: [{ goal: id, class: 'agent-fail', cause, reason: 'the previous body ended', action: 'Do the named thing', wallMin: 20, peakRssMb: null }] };
    }
    goals[id] = { id, version: '0.4.31', kind: 'cell', world: 'ops', priority: 'P0', title: id, done: 'x', route: 'goal', why: 'x', goal: `Build ${id}`, at: ago(300), progressAt: ago(120), attempts: 2, triedHosts: [], batch: `${id}-2`, host: 'body-host', status: 'carded', doctored: [{ at: ago(240), cause, way: 'again' }] } as Row;
  }
  goals.WAIT = { id: 'WAIT', version: '0.4.31', kind: 'cell', world: 'ops', priority: 'P0', title: 'WAIT', done: 'x', route: 'goal', why: 'x', goal: 'Build WAIT', at: ago(300), progressAt: ago(120), attempts: 1, triedHosts: [], batch: 'WAIT-1', host: 'body-host', status: 'placed', summary: 'answer awaits HQ' } as Row;
  batches['WAIT-1'] = { id: 'WAIT-1', host: 'body-host', at: ago(180), state: 'placed', goals: ['WAIT'], splitPending: true, splitPendingAt: ago(120) };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
  const card = loadCard('run-doctor'), memory = fileAgentMemory(root, card.id, card.supervisor), live = liveDeps(root);
  const claimed: string[] = [];
  const deps: RunDoctorDeps = {
    monotonicNow: () => 0, desk: () => ({ store: fileDeskStore(join(root, 'desk'), () => NOW), kinds: loadJobKinds(), prs: [] }),
    redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [], inflight: () => false, retry: live.retry,
    diagnoses: live.diagnoses, writeDiagnosis: live.writeDiagnosis, recordRunVisit: live.recordRunVisit, retries: live.retries, recordRetry: live.recordRetry,
    fleet: live.fleet, sendGoal: live.sendGoal, openRepair: live.openRepair,
    claimDone: f => { claimed.push(f.goal); return f.goal === 'ACCEPT'; },
  };
  const report = await tickAgent(card, createBody({ card, stateRoot: root }, deps), { memory, post: () => 1, beat() {}, speak() {}, llm: null }, new Date(NOW), { clockMs: () => 0 });
  assert.equal(report.error, undefined);
  assert.deepEqual(report.acted.filter(action => action.endsWith(':goal:ACCEPT')), ['run-cancel-stale:goal:ACCEPT'], 'repeated green chooses completion instead of escalation');
  assert.deepEqual(claimed.sort(), ['ACCEPT', 'REJECT'], 'both repeated completed outcomes must reach claimDone');
  takeGoalQueue(dir, goals, 100).settle();
  const repairs = failures(root);
  assert.deepEqual([claimed.includes('ACCEPT'), goals.ACCEPT!.status, repairs.filter(r => r.ref === 'fleet-cause:main-already-green')], [true, 'failed', []], 'accepted repeated completion is sent without opening a repair');
  assert.equal(goals.REJECT!.status, 'carded', 'rejected completion must leave the goal open');
  assert.deepEqual(repairs.filter(r => r.ref === 'fleet-cause:no-answer').map(r => r.signature), ['no-answer'], 'repeated again must open a repair');
  assert.deepEqual([report.acted.includes('run-escalate:goal:WAIT'), goals.WAIT!.status, repairs.filter(r => r.ref === 'fleet-cause:answer-not-taken').map(r => r.signature)], [true, 'placed', ['answer-not-taken']], 'notTaken uses its own repair and stays open');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-1C487E0018D39D2E4F59-4928-PROOF',
  title: 'Repeated completed goals go through evidence before escalation',
  async run({ universeRoot, recorder }) {
    try { await proveRepeatedDone(universeRoot); recorder.event('doctor.repeated-done', { checked: true }); return { ok: true }; }
    catch (e) { return { ok: false, reason: 'repeated completed goal must reach the evidence gate', diff: String(e) }; }
  },
}];
