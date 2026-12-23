import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-RECOVERY-0C465DBA586028D88C89-228';
const incident = '0C465DBA586028D88C89-228';

// FU-RECOVERY-0C465DBA586028D88C89-228 · body: "Host environment suspected".
// The original loop failure row vanished from the ledger (eln fail show = Unknown),
// so the cell contract (E1/U1) is the requirement: a capsule that fails on its
// first host is placed again on another host, and the fleet conductor harvests
// the recovery with its PR open — with the original failure evidence preserved.
export async function hostEnvRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-22T04:00:00Z');
  const head = 'abcdef0123456789abcdef0123456789abcdef01';
  const report = { id: incident, kind: 'loop', ref: 'fixture-host-env', line: 'Host environment suspected',
    evidence: 'run=fixture-host-env-228', status: 'fixing', cell: id, goalId: id, count: 1, submitted: +now };
  writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  // The goal was authored once with the recovery brief embedded (nodeWrite's recovery.get path) before its first
  // placement — an infra re-queue re-places the SAME text without rewriting, so the original failure evidence
  // must survive the re-placement (that preservation is the E1 contract of this scene).
  const brief = JSON.stringify({ line: report.line, ref: report.ref, evidence: report.evidence, id: report.id, count: report.count });
  const goal: GoalRow = {
    id, version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0', title: 'RECOVERY loop failure ' + incident,
    done: 'Investigate the reported failure, repair its cause and verify with a regression test.',
    route: 'goal', external: true, why: 'failure-inbox ' + incident, status: 'placed', host: 'first', batch: 'first',
    goal: 'Investigate the reported failure. Failure inbox row: ' + brief, contract: simCellContract(id), attempts: 0, at: now.toISOString(), triedHosts: ['first'],
    files: ['src/fixture-host-env.ts'],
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
      ? { id, state: 'failed', summary: 'Host environment suspected — ssh: connect to host first port 22: connection refused' }
      : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=42 head=${head}` }] }),
    prView: pr => pr === 42 ? { state: 'OPEN', isDraft: true, head } : null,
  };
  const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodeHarvest(d);
  nodeAutopsy(d);
  // FLEET-INFRA-FAILURE-NO-ATTEMPT: a host fault re-places (verified · not rewritten · attempts not counted)
  assert.equal(readLedger(d).goals[id]?.status, 'verified');
  assert.equal(readLedger(d).goals[id]?.cls, 'infra');
  assert.equal(readLedger(d).goals[id]?.attempts, 0);
  await nodeWrite(d);   // the write node rewrites only 'routed' — the infra re-queue must keep the same goal text
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  assert.equal(readLedger(d).goals[id]?.host, 'second');
  assert.deepEqual(sent.map(g => g.files), [['src/fixture-host-env.ts']]);
  assert.deepEqual(nodeHarvest(d).queued, [42]);
  assert.equal(readLedger(d).goals[id]?.pr, 42);
  assert.match(sent[0]!.goal, /"line":"Host environment suspected","ref":"fixture-host-env","evidence":"run=fixture-host-env-228"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-0C465DBA586028D88C89-228-PROOF',
  title: 'A host-environment capsule failure is re-placed and harvested with its PR open',
  async run(ctx) {
    ctx.recorder.event('recovery.host-env', await hostEnvRecovery(ctx.universeRoot));
    return { ok: true };
  },
}];
