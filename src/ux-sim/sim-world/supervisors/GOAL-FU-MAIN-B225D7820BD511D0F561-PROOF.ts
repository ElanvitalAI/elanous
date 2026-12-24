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

const id = 'FU-MAIN-B225D7820BD511D0F561';
const incident = '8543C8ECE89DF8D11AF9-2406';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');

export async function testFailureRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T11:30:00Z');
  const head = 'abcdef1234567890abcdef1234567890abcdef12';
  const pr = 424;
  const report = {
    id: incident,
    kind: 'test',
    ref: 'scripts/graph-units/verbs-runner-compat.test.ts > verb-make converts an outcome-less model response into its declared failed exit',
    line: 'test failure',
    by: 'simulated-inbox',
    evidence: 'simulated initial test failure',
    status: 'routed',
    cell: id,
    goalId: id,
    count: 1,
    submitted: 1798024400000,
  };
  writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  const brief = JSON.stringify({
    line: report.line,
    ref: report.ref,
    evidence: report.evidence,
    id: report.id,
    count: report.count,
  });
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
    files: ['scripts/graph-units/verbs-runner-compat.test.ts'],
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first }, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'supervisors' }, spot: {} }, limited: {} }));
  const sent: BatchGoalRow[] = [];
  const unexpected = () => { throw Error('Unexpected external call'); };
  const ports: ConductorPorts = {
    boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
    pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
    brain: async () => 'Reproduce first.', hosts: () => ['second'], preemptible: () => false,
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
  assert.deepEqual(sent.map(g => g.files), [['scripts/graph-units/verbs-runner-compat.test.ts']]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  assert.match(sent[0]!.goal, /"id":"8543C8ECE89DF8D11AF9-2406"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-B225D7820BD511D0F561-PROOF',
  title: 'Recovery retry, open PR harvest, and named regression evidence',
  async run(ctx) {
    ctx.recorder.event('recovery.test-failure', await testFailureRecovery(ctx.universeRoot));
    const ancestor = spawnSync('git', ['merge-base', '--is-ancestor', '9b3417eaf8a9ca082146cb50fb82f42151ea6938', 'HEAD'], { cwd: REPO_ROOT });
    const result = spawnSync('bun', ['test', 'scripts/graph-units/verbs-runner-compat.test.ts', '-t', 'verb-make routes a maker without an artifact through its declared failed exit'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000 });
    const output = (result.stdout ?? '') + (result.stderr ?? '');
    if (ancestor.status !== 0 || result.status !== 0 || !output.includes('(pass) verb-make routes a maker without an artifact through its declared failed exit') || !/\b[1-9]\d* pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure('The main repair is not an ancestor or the replacement test did not pass.\n' + output, 'Replacement test or main repair history missing');
    }
    return { ok: true };
  },
}];
