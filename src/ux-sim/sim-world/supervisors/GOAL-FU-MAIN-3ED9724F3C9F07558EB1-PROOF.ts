import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldScenarios as matrixScenarios } from '../enterprise/subagent-verb-ladder-matrix-scene.js';
import { type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-3ED9724F3C9F07558EB1';
const incident = '90B3BC443747FF604906-2468';
// The PR number and open state below are synthetic conductor-port inputs, not a real receipt.
export async function testFailureRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T11:30:00Z');
  const head = '7771fdcfa619de0f82818d0bee7664ee1c2c3130';
  const pr = 12345;
  const report = {
    id: incident,
    kind: 'test',
    ref: 'src/ux-sim/sim-world/enterprise/subagent-verb-ladder-matrix-scene.ts > SUBAGENT-VERB-LADDER-MATRIX-SCENE',
    line: 'test failure',
    by: 'pregate:recovery-main-scene',
    evidence: 'recovery-main-scene: RED on base head',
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
    files: ['src/ux-sim/sim-world/enterprise/subagent-verb-ladder-matrix-scene.ts'],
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
  assert.deepEqual(sent.map(g => g.files), [['src/ux-sim/sim-world/enterprise/subagent-verb-ladder-matrix-scene.ts']]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  assert.match(sent[0]!.goal, /"id":"90B3BC443747FF604906-2468"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-3ED9724F3C9F07558EB1-PROOF',
  title: 'Matrix scene and recovery re-placement and harvest',
  async run(ctx) {
    const matrix = matrixScenarios.find(s => s.id === 'SUBAGENT-VERB-LADDER-MATRIX-SCENE')!;
    const outcome = await matrix.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'matrix-proof') });
    if (!outcome.ok) return outcome;
    ctx.recorder.event('matrix-scene', { ok: true });
    ctx.recorder.event('recovery.test-failure', await testFailureRecovery(ctx.universeRoot));
    return { ok: true };
  },
}];
