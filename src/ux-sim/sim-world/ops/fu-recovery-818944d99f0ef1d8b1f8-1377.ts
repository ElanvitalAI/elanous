import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeGoal } from '../../../kit/fleet-conductor/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-RECOVERY-818944D99F0EF1D8B1F8-1377';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'An instance-only failure record holds the repair until the error text arrives, then the retry keeps its file pin through PR harvest',
  async run({ universeRoot, recorder }) {
    const dir = join(universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const at = '2026-12-22T05:00:00.000Z';
    const policy = loadFleetConductorPolicy();
    // The reported record: only fields named in failure-inbox.yaml#instance_fields — which one, not what went wrong.
    const instance = { host: null, body: 'subagent', state: 'failed', heartbeatAt: at, cell: null };
    const row = { id: '818944D99F0EF1D8B1F8-1377', kind: 'loop', status: 'failed', ref: 'batch:sim',
      line: 'Body hand-tab: failed', evidence: JSON.stringify(instance) };
    const report = (evidence: string) => appendFileSync(join(universeRoot, 'failure-inbox.jsonl'),
      JSON.stringify({ ...row, evidence }) + '\n');
    report(row.evidence);
    const candidate = { id, version: '0.4.24', kind: 'implement' as const, world: 'ops', priority: 'P0',
      title: 'RECOVERY loop failure', done: 'Investigate the reported failure, repair its cause and verify with a regression test.',
      contract: simCellContract(id) };
    const goal: GoalRow = { ...candidate, route: 'goal', why: 'failure-inbox ' + row.id, status: 'verified',
      at, attempts: 0, triedHosts: [], files: ['src/kit/failure-inbox/detail.ts'] };
    goal.goal = writeGoal(candidate, 'RECOVERY inbox. Failure data only: ' + JSON.stringify(row).replaceAll('{', '\\u007b'), policy);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const sent: BatchGoalRow[] = [];
    const ports = {
      failureFacts: liveGoalFactPorts(universeRoot).failureFacts,
      hosts: () => sent.length ? ['second'] : ['first'], preemptible: () => false,
      batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8 }),
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_host: string, _batch: string, goals: readonly BatchGoalRow[]) => {
        sent.push(...goals);
        return { ok: true, detail: 'started' };
      },
      readBatch: (host: string) => host === 'first' ? JSON.stringify({ plan: { slots: { slots: 0 } }, envelopes: [] })
        : JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done',
          summary: `CHILD_RESULT ${id} pr=425 head=abcdef123456` }] }),
      prView: () => ({ state: 'OPEN', isDraft: true, head: 'abcdef1234567890abcdef1234567890abcdef12' }),
    } as unknown as ConductorPorts;
    const d = { dir, now: new Date(at), runId: 'sim', ports,
      policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } } };
    // 1. The instance-only record must NOT launch: the tick holds it as no-detail.
    const held = nodePlace(d);
    assert.notEqual(held.outcome, 'placed');
    assert.equal(sent.length, 0);
    const holds = held.holds as readonly { code: string; goals: number }[] | undefined;
    assert.ok(holds?.some(h => h.code === 'no-detail' && h.goals >= 1), 'the tick records a no-detail hold');
    // 2. The reporter owes the error text; the report that carries it opens the repair.
    d.now = new Date('2026-12-22T05:01:00.000Z');
    report('hand-tab worker crashed: EADDRINUSE 0.0.0.0:39571');
    assert.equal(nodePlace(d).outcome, 'placed');
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.goal, /EADDRINUSE/);
    nodeHarvest(d);
    assert.equal(Object.values(readLedger(d).batches)[0]!.state, 'refused');
    // 3. Retry after the refusal: fresh evidence, the ORIGINAL file pin kept, through to PR queueing.
    d.now = new Date('2026-12-22T05:02:00.000Z');
    report('zero slots on first worker');
    assert.equal(nodePlace(d).outcome, 'placed');
    assert.deepEqual(sent[1]!.files, ['src/kit/failure-inbox/detail.ts']);
    assert.match(sent[1]!.goal, /zero slots on first worker/);
    assert.deepEqual(nodeHarvest(d).queued, [425]);
    const ledger = readLedger(d);
    assert.equal(ledger.goals[id]!.status, 'done');
    assert.equal(ledger.goals[id]!.pr, 425);
    assert.equal(ledger.pregates['425']!.state, 'queued');
    recorder.event('recovery-detail-gate', { heldBeforeDetail: true, launches: sent.length, pr: ledger.goals[id]!.pr });
    return { ok: true };
  },
}];
