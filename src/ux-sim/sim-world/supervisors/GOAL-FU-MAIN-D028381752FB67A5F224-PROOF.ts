import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-D028381752FB67A5F224';
const incident = '787A2D2D';
const TEST_FILE = 'src/kit/elan-resident/tc-scale-dispatch-organ.sim.test.ts';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');

/** C1: execute the repaired focused test file through Bun. */
export function verifyMainTest(testFile = TEST_FILE): { ok: true; testFile: string } | { ok: false; diff: string } {
  const run = spawnSync('bun', ['test', testFile], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120_000,
  });
  const combined = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
  if (run.status === 0 && /\b3 pass\b/.test(combined) && /\b0 fail\b/.test(combined)) {
    return { ok: true, testFile };
  }
  const diff = `bun test ${testFile} exit ${run.status}\n${(run.stdout ?? '').slice(-2000)}\n${(run.stderr ?? '').slice(-2000)}`;
  return { ok: false, diff };
}

/**
 * E1 + U1: FU-MAIN-D028381752FB67A5F224 is placed again after its first capsule failed,
 * and the fleet conductor harvests FU-MAIN-D028381752FB67A5F224 with a simulated PR open.
 */
export async function verifyConductorRecovery(
  root: string,
  opts?: { readBatchOverride?: ConductorPorts['readBatch'] },
) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T20:39:19Z');
  const head = '48ca5f934404301706ddd65f04efc50d59a87183';
  const pr = 52753;
  const report = {
    id: incident,
    kind: 'test',
    ref: TEST_FILE,
    line: 'test failure',
    by: 'pregate',
    evidence: 'tc-scale-dispatch-organ.sim.test.ts failed on main before PR #52753',
    status: 'routed',
    cell: id,
    goalId: id,
    count: 1,
    submitted: 1798058359000,
  };
  writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  const brief = JSON.stringify({ line: report.line, ref: report.ref, evidence: report.evidence, id: report.id, count: report.count });
  const goal: GoalRow = {
    id,
    version: '0.4.24',
    kind: 'implement',
    world: 'supervisors',
    priority: 'P0',
    title: 'RECOVERY test failure ' + incident,
    done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.',
    route: 'goal',
    external: true,
    why: 'failure-inbox ' + incident,
    status: 'placed',
    host: 'first',
    batch: 'first',
    goal: 'Reproduce first. Failure inbox row: ' + brief,
    contract: simCellContract(id),
    attempts: 0,
    at: now.toISOString(),
    triedHosts: ['first'],
    files: [TEST_FILE],
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' };
  const healthy = { id: 'healthy', host: 'second', at: now.toISOString(), finishedAt: now.toISOString(), state: 'harvested', goals: Array.from({ length: 10 }, (_, i) => `OTHER-${i}`), executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first, healthy }, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'supervisors' }, spot: {} }, limited: {} }));
  const sent: BatchGoalRow[] = [];
  const unexpected = () => { throw Error('Unexpected external call'); };
  const defaultReadBatch: ConductorPorts['readBatch'] = host => JSON.stringify({
    plan: { slots: { slots: 1 } },
    envelopes: [host === 'first'
      ? { id, state: 'failed', summary: 'test failure — capsule boundary: no envelope written — terminal aborted' }
      : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }],
  });
  const ports: ConductorPorts = {
    boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
    pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
    brain: async () => 'Reproduce first.',
    hosts: () => ['second'],
    preemptible: () => false,
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
    readBatch: opts?.readBatchOverride ?? defaultReadBatch,
    prView: p => p === pr ? { state: 'OPEN', isDraft: false, head } : null,
  };
  const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodeHarvest(d);
  nodeAutopsy(d);
  assert.equal(readLedger(d).goals[id]?.status, 'verified');
  assert.equal(readLedger(d).goals[id]?.cls, 'aborted');
  assert.equal(readLedger(d).goals[id]?.attempts, 1);
  await nodeWrite(d);
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  assert.equal(readLedger(d).goals[id]?.host, 'second');
  assert.deepEqual(sent.map(g => g.files), [[TEST_FILE]]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  assert.match(sent[0]!.goal, /"line":"test failure","ref":"src\/kit\/elan-resident\/tc-scale-dispatch-organ\.sim\.test\.ts"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-D028381752FB67A5F224-PROOF',
  title: 'tc-scale-dispatch-organ passes and FU-MAIN-D028381752FB67A5F224 re-places and harvests with a simulated PR open',
  async run(ctx) {
    const c1 = verifyMainTest();
    if (!c1.ok) return simWorldFailure(c1.diff, 'GOAL-FU-MAIN-D028381752FB67A5F224-PROOF C1 failed');
    const conductor = await verifyConductorRecovery(ctx.universeRoot);
    ctx.recorder.event('recovery.test-failure', { testFile: c1.testFile, ...conductor });
    ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1 });
    return { ok: true };
  },
}];
