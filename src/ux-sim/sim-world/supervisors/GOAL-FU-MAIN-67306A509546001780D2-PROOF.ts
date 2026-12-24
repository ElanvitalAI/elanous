import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-67306A509546001780D2';
const incident = 'DD5E5A8152090D58B3B4-2684';
const productFiles = ['src/cli/tasks-cli.test.ts'];

// E1 + U1: FU-MAIN-67306A509546001780D2 is placed again after its first capsule failed,
// and the fleet conductor harvests a simulated open PR (not a real PR for this goal).
async function verifyConductorRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T12:00:00Z');
  const head = 'aea474fc2998f1c23f4c4591635bc835c2d944be';
  const pr = 49884;
  const report = {
    id: incident,
    kind: 'test',
    ref: 'src/cli/tasks-cli.test.ts',
    line: 'hidden parent-host contract probe emits this CLI build’s own compatibility facts',
    by: 'pregate',
    evidence: 'original failure report and current execution are required',
    status: 'routed',
    cell: id,
    goalId: id,
    count: 1,
    submitted: 1798020952000,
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
    files: productFiles,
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

  // C1: a launcher receipt is an external input; the conductor decides whether it closes the goal.
  const greenDir = join(root, 'green/loop-agents/fleet-conductor');
  mkdirSync(greenDir, { recursive: true });
  writeFileSync(join(greenDir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first }, pregates: {} }));
  const greenPorts: ConductorPorts = { ...ports, readBatch: () => JSON.stringify({
    plan: { slots: { slots: 1 } },
    envelopes: [{ id, state: 'done', testedGreen: true, summary: `CHILD_RESULT ${id} pr=none test-green ${head} 1 pass 0 fail` }],
  }) };
  const greenRun = { ...d, dir: greenDir, ports: greenPorts, runId: 'green-receipt' };
  const greenHarvest = nodeHarvest(greenRun);
  const closed = readLedger(greenRun).goals[id];
  assert.equal(closed?.status, 'done', `C1 green test must close the goal: expected done, observed ${closed?.status}`);
  assert.equal(closed?.greenReceipt, `test green ${head} 1 pass 0 fail`, `C1 closure must retain test evidence: expected test green ${head} 1 pass 0 fail, observed ${closed?.greenReceipt}`);
  assert.equal(closed?.pr, undefined, `C1 green test must not open a PR: expected no PR, observed ${closed?.pr}`);
  assert.deepEqual(greenHarvest.queued, [], `C1 green test must not queue a PR: expected [], observed ${JSON.stringify(greenHarvest.queued)}`);

  nodeHarvest(d);
  nodeAutopsy(d);
  assert.equal(readLedger(d).goals[id]?.status, 'verified');
  assert.equal(readLedger(d).goals[id]?.cls, 'aborted');
  assert.equal(readLedger(d).goals[id]?.attempts, 1);
  await nodeWrite(d);
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  assert.equal(readLedger(d).goals[id]?.host, 'second');
  assert.deepEqual(sent.map(g => g.files), [productFiles]);
  assert.match(sent[0]!.goal, /"id":"DD5E5A8152090D58B3B4-2684"/);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-67306A509546001780D2-PROOF',
  title: 'Recovery green receipt and simulated retry with open PR',
  async run(ctx) {
    const test = spawnSync(process.execPath, ['test', 'src/cli/tasks-cli.test.ts', '-t', 'hidden parent-host contract probe emits this CLI build’s own compatibility facts'], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000 });
    const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
    assert.equal(test.status, 0, `named test failed or timed out: ${output}`);
    assert.match(output, /^\s*1 pass\s*$/m);
    assert.match(output, /^\s*0 fail\s*$/m);
    const conductor = await verifyConductorRecovery(ctx.universeRoot);
    ctx.recorder.event('recovery.test-failure', { namedTest: '1 pass 0 fail', ...conductor });
    return { ok: true };
  },
}];
