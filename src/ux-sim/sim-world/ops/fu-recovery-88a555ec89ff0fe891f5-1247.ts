import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-RECOVERY-88A555EC89FF0FE891F5-1247';
const incident = '88A555EC89FF0FE891F5-1247';

export async function retryRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-22T04:00:00Z');
  const head = 'abcdef0123456789abcdef0123456789abcdef01';
  const report = { id: incident, kind: 'loop', ref: 'fixture-loop', line: 'Synthetic tick failed',
    evidence: 'run=fixture-42', status: 'fixing', cell: id, goalId: id, count: 1, submitted: +now };
  writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  const goal: GoalRow = {
    id, version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0', title: 'RECOVERY loop failure ' + incident,
    done: 'Investigate the reported failure, repair its cause and verify with a regression test.',
    route: 'goal', external: true, why: 'failure-inbox ' + incident, status: 'placed', host: 'first', batch: 'first',
    goal: 'Refused goal', contract: simCellContract(id), attempts: 0, at: now.toISOString(), triedHosts: ['first'],
    files: ['src/fixture-loop.ts'],
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first }, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
  const sent: BatchGoalRow[] = [];
  const unexpected = () => { throw Error('Unexpected external call'); };
  const ports: ConductorPorts = {
    boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
    pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
    brain: async () => 'Investigate the reported failure.', hosts: () => ['second'], preemptible: () => false,
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
    readBatch: host => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [host === 'first'
      ? { id, state: 'failed', summary: 'PrinciplesRefusedError: principles-lint core-edge-proof @launch' }
      : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=42 head=${head}` }] }),
    prView: pr => pr === 42 ? { state: 'OPEN', isDraft: true, head } : null,
  };
  const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodeHarvest(d);
  nodeAutopsy(d);
  assert.equal(readLedger(d).goals[id]?.status, 'routed');
  await nodeWrite(d);
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  // It is written again before it is sent, and a goal of product files is given its test then (SPLIT-PIECE-GETS-ITS-TEST).
  assert.deepEqual(sent.map(g => g.files), [['src/fixture-loop.ts', 'src/fixture-loop.test.ts']]);
  assert.deepEqual(nodeHarvest(d).queued, [42]);
  assert.equal(readLedger(d).goals[id]?.pr, 42);
  assert.match(sent[0]!.goal, /"line":"Synthetic tick failed","ref":"fixture-loop","evidence":"run=fixture-42"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Recovery retries keep the original failure evidence through placement and PR harvest',
  async run(ctx) {
    ctx.recorder.event('recovery.retry', await retryRecovery(ctx.universeRoot));
    return { ok: true };
  },
}];
