import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldScenarios as opsScenarios } from '../ops/fu-main-624814bf296047e50629.js';
import type { SimWorldScenario } from '../types.js';
import { verifyWorker } from './fu-main-624814bf-worker.js';

const id = 'FU-MAIN-624814BF296047E50629';
const incident = '4D177D77F2870B08226E-238';
const productFiles = [
  'src/ux-sim/sim-world/ops/fu-main-624814bf296047e50629.ts',
  'src/ux-sim/worlds/expect/ops/fu-main-624814bf296047e50629.json',
  'src/ux-sim/worlds/packs/ops/fu-main-624814bf296047e50629.yaml',
];

// C1: ops/FU-MAIN-624814BF296047E50629 (#49884, updated by #52142 / COREFIX-49884) keeps
// unverified recovery failures unresolved (red) when the original failure report and current
// execution are missing rather than falsely claiming green from a checkout source scan.
async function verifyUnresolvedRecoveryFailure(root: string) {
  const opsRoot = join(root, 'ops-c1');
  mkdirSync(opsRoot, { recursive: true });
  const events: Array<{ type: string; payload?: unknown }> = [];
  const outcome = await opsScenarios[0]!.run({
    universeRoot: opsRoot,
    recorder: {
      event: (type: string, payload?: unknown) => {
        events.push({ type, payload });
      },
    },
  } as never);
  assert.equal(outcome.ok, false, 'expected ops/FU-MAIN-624814BF296047E50629 to remain red/unresolved without original report');
  if (!outcome.ok) {
    assert.equal(outcome.reason, 'original failure identity and current result unresolved');
    assert.equal(outcome.diff, 'original failure report and current execution are required');
  }
  const rows = failures(opsRoot);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.id, 'D4A17A15EF98C11A8018-0');
  return { eventsCount: events.length, fixtureId: rows[0]?.id };
}

// E1 + U1: FU-MAIN-624814BF296047E50629 is placed again after its first capsule failed,
// and the fleet conductor harvests FU-MAIN-624814BF296047E50629 with PR #49884 open.
async function verifyConductorRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T12:00:00Z');
  const head = 'aea474fc2998f1c23f4c4591635bc835c2d944be';
  const pr = 49884;
  const report = {
    id: incident,
    kind: 'test',
    ref: 'src/ux-sim/sim-world/ops/fu-main-624814bf296047e50629.ts',
    line: 'test failure',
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
  assert.match(sent[0]!.goal, /"id":"4D177D77F2870B08226E-238"/);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-624814BF296047E50629-PROOF',
  title: 'ops/FU-MAIN-624814BF296047E50629 stays unresolved without original report, and FU-MAIN-624814BF296047E50629 re-places and harvests with PR #49884 open',
  async run(ctx) {
    await verifyWorker(join(ctx.universeRoot, 'worker-proof'));
    const c1 = await verifyUnresolvedRecoveryFailure(ctx.universeRoot);
    const conductor = await verifyConductorRecovery(ctx.universeRoot);
    ctx.recorder.event('recovery.test-failure', { ...c1, ...conductor });
    return { ok: true };
  },
}];
