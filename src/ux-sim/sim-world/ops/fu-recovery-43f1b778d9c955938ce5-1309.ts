import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-RECOVERY-43F1B778D9C955938CE5-1309';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Recovery retry carries the incident and file pin through open PR harvest',
  async run({ universeRoot, recorder }) {
    const dir = join(universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    // The worker sees only a generic prompt. Keep the synthetic diagnostic exclusively in the HQ inbox.
    writeFileSync(join(universeRoot, 'failure-inbox.jsonl'), JSON.stringify({
      id: '43F1B778D9C955938CE5-1309', kind: 'loop', status: 'routed', cell: id,
      line: 'Body capsule: lost', ref: 'batch:sim-17', evidence: 'Worker disappeared during placement',
    }) + '\n');
    const at = '2026-12-20T00:00:00Z';
    const goal = { id, version: '0.4.24', priority: 'P0', world: 'ops', kind: 'implement', route: 'goal',
      title: 'RECOVERY loop failure', done: 'Investigate the reported failure', goal: id + ' — investigate the reported failure',
      status: 'placed', batch: 'first', host: 'gone', attempted: false, attempts: 1, triedHosts: ['gone'], at,
      files: ['src/kit/fleet-conductor/graph-nodes.ts'] };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, pregates: {},
      batches: { first: { id: 'first', host: 'gone', goals: [id], state: 'placed', at } } }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const sent: BatchGoalRow[] = [];
    const head = 'a'.repeat(40);
    const ports = {
      failureFacts: liveGoalFactPorts(universeRoot).failureFacts,
      hosts: () => ['replacement'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_host: string, _batch: string, goals: readonly BatchGoalRow[]) => {
        sent.push(...goals);
        return { ok: true, detail: 'started' };
      },
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [
        { id, state: 'done', summary: `CHILD_RESULT ${id} pr=41309 head=${head}` },
      ] }),
      prView: (pr: number) => pr === 41309 ? { state: 'OPEN', head, isDraft: true } : null,
    } as unknown as ConductorPorts;
    const policy = loadFleetConductorPolicy();
    const d = { dir, ports, runId: 'sim', now: new Date('2026-12-22T04:27:00Z'),
      policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } } };
    nodeHarvest(d);
    assert.equal(readLedger(d).batches.first?.state, 'lost');
    assert.equal(readLedger(d).goals[id]?.status, 'verified');
    assert.equal(nodePlace(d).outcome, 'placed');
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.id, id);
    assert.deepEqual(sent[0]?.files, ['src/kit/fleet-conductor/graph-nodes.ts']);
    assert.match(sent[0]!.goal, /Body capsule: lost/);
    assert.match(sent[0]!.goal, /batch:sim-17/);
    assert.match(sent[0]!.goal, /Worker disappeared during placement/);
    const harvested = nodeHarvest(d);
    assert.deepEqual(harvested.queued, [41309]);
    assert.equal(readLedger(d).goals[id]?.pr, 41309);
    recorder.event('recovery-retry', { files: sent[0]!.files, queued: harvested.queued });
    return { ok: true };
  },
}];
