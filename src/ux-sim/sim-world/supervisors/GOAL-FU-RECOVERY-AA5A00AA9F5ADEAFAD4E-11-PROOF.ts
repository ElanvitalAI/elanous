import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeGoal } from '../../../kit/fleet-conductor/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-RECOVERY-AA5A00AA9F5ADEAFAD4E-11';
const sceneId = 'GOAL-' + id + '-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: sceneId, title: 'A recovery retry carries fresh evidence and its file pin through PR harvest',
  async run({ universeRoot, recorder }) {
    const dir = join(universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const at = '2026-12-22T04:00:00.000Z';
    const policy = loadFleetConductorPolicy();
    const row = { id: 'AA5A00AA9F5ADEAFAD4E-11', kind: 'loop', status: 'fixing', ref: 'batch:sim',
      line: 'Body capsule: refused', evidence: 'awaiting slot report' };
    const report = (evidence: string) => appendFileSync(join(universeRoot, 'failure-inbox.jsonl'),
      JSON.stringify({ ...row, evidence }) + '\n');
    report(row.evidence);
    const candidate = { id, version: '0.4.24', kind: 'implement' as const, world: 'ops', priority: 'P0',
      title: 'RECOVERY loop failure', done: 'Investigate the reported failure, repair its cause and verify with a regression test.',
      contract: simCellContract(id) };
    const goal: GoalRow = { ...candidate, route: 'goal', why: 'failure-inbox ' + row.id, status: 'verified',
      at, attempts: 0, triedHosts: [], files: ['src/kit/fleet-conductor/goal-facts.ts'] };
    goal.goal = writeGoal(candidate, 'RECOVERY inbox. Failure data only: ' + JSON.stringify(row).replaceAll('{', '\\u007b'), policy);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const sent: BatchGoalRow[] = [];
    const placementHosts: string[] = [];
    const ports = {
      failureFacts: liveGoalFactPorts(universeRoot).failureFacts,
      hosts: () => sent.length ? ['second'] : ['first'], preemptible: () => false,
      batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8 }),
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: (host: string, _batch: string, goals: readonly BatchGoalRow[]) => {
        placementHosts.push(host);
        sent.push(...goals);
        return { ok: true, detail: 'started' };
      },
      readBatch: (host: string) => host === 'first' ? JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'ssh: connect to host first port 22: Connection refused' }] })
        : JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done',
          summary: `CHILD_RESULT ${id} pr=424 head=abcdef123456` }] }),
      prView: () => ({ state: 'OPEN', isDraft: true, head: 'abcdef1234567890abcdef1234567890abcdef12' }),
    } as unknown as ConductorPorts;
    const d = { dir, now: new Date(at), runId: 'sim', ports,
      policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } } };
    assert.equal(nodePlace(d).outcome, 'placed');
    assert.match(sent[0]!.goal, /awaiting slot report/);
    nodeHarvest(d);
    assert.equal(readLedger(d).goals[id]!.status, 'autopsy');
    nodeAutopsy(d);
    assert.equal(readLedger(d).goals[id]!.status, 'verified');
    report('zero slots on first worker');
    d.now = new Date('2026-12-22T04:01:00.000Z');
    assert.equal(nodePlace(d).outcome, 'placed');
    assert.deepEqual(placementHosts, ['first', 'second']);
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1]!.files, ['src/kit/fleet-conductor/goal-facts.ts']);
    assert.match(sent[1]!.goal, /zero slots on first worker/);
    assert.doesNotMatch(sent[1]!.goal, /awaiting slot report/);
    assert.deepEqual(nodeHarvest(d).queued, [424]);
    const ledger = readLedger(d);
    assert.equal(ledger.goals[id]!.status, 'done');
    assert.equal(ledger.pregates['424']!.state, 'queued');
    recorder.event('recovery-retry', { launches: sent.length, pr: ledger.goals[id]!.pr });
    return { ok: true };
  },
}];
