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

const id = 'FU-MAIN-D13CC180165C6CC7E3ED';
const incident = '81AE30E424836B00432A-2121';
const TEST_FILE = 'src/agent-mission/driver-pty-link.test.ts';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');

// C1: Reproduce first. PR #51914 (e90cbcae4c) switched driver-pty-link.test.ts from codexBackend
// to agyBackend and rethrows actual.error so the PTY link test runs green on main without depending
// on host Codex account state.
function verifyDriverPtyLinkTest(): { ok: true; testFile: string } | { ok: false; diff: string } {
  const run = spawnSync('bun', ['test', TEST_FILE], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120_000,
  });
  if (run.status === 0) return { ok: true, testFile: TEST_FILE };
  const diff = `bun test ${TEST_FILE} exit ${run.status}\n${(run.stdout ?? '').slice(-2000)}\n${(run.stderr ?? '').slice(-2000)}`;
  return { ok: false, diff };
}

// E1 + U1: FU-MAIN-D13CC180165C6CC7E3ED is placed again after its first capsule failed,
// and the fleet conductor harvests FU-MAIN-D13CC180165C6CC7E3ED with PR #51914 open.
async function verifyConductorRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T17:32:36Z');
  const head = 'e90cbcae4c34f95738362fd53586a4a3216bcbfe';
  const pr = 51914;
  const report = {
    id: incident,
    kind: 'test',
    ref: TEST_FILE,
    line: 'test failure',
    by: 'pregate',
    evidence: 'RED on main with codexBackend in driver-pty-link.test.ts',
    status: 'routed',
    cell: id,
    goalId: id,
    count: 1,
    submitted: 1798047156000,
  };
  writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  const brief = JSON.stringify({ line: report.line, ref: report.ref, evidence: report.evidence, id: report.id, count: report.count });
  const goal: GoalRow = {
    id,
    version: '0.4.25',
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
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first }, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'supervisors' }, spot: {} }, limited: {} }));
  const sent: BatchGoalRow[] = [];
  const unexpected = () => { throw Error('Unexpected external call'); };
  const ports: ConductorPorts = {
    boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
    pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
    brain: async () => 'Reproduce first.',
    hosts: () => ['second'],
    preemptible: () => false,
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
    readBatch: host => JSON.stringify({
      plan: { slots: { slots: 1 } },
      envelopes: [host === 'first'
        ? { id, state: 'failed', summary: 'test failure — capsule boundary: no envelope written — terminal aborted' }
        : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }],
    }),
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
  assert.match(sent[0]!.goal, /"line":"test failure","ref":"src\/agent-mission\/driver-pty-link\.test\.ts"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-D13CC180165C6CC7E3ED-PROOF',
  title: 'driver-pty-link.test.ts passes on main and FU-MAIN-D13CC180165C6CC7E3ED re-places and harvests with PR #51914 open',
  async run(ctx) {
    const c1 = verifyDriverPtyLinkTest();
    if (!c1.ok) return simWorldFailure(c1.diff, 'GOAL-FU-MAIN-D13CC180165C6CC7E3ED-PROOF C1 failed');
    const conductor = await verifyConductorRecovery(ctx.universeRoot);
    ctx.recorder.event('recovery.test-failure', { testFile: c1.testFile, ...conductor });
    return { ok: true };
  },
}];
