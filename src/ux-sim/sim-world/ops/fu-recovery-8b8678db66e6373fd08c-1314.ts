import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-RECOVERY-8B8678DB66E6373FD08C-1314';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Recovery preserves the incident and file pin through capsule loss and open PR harvest',
  async run({ universeRoot: dir, recorder }) {
    // Synthetic diagnostic. The dispatched cell contained no original inbox line.
    const at = '2026-12-22T01:00:00Z';
    const incident = { id: '8B8678DB66E6373FD08C-1314', kind: 'loop', status: 'fixing', cell: id,
      line: 'Synthetic loop stopped', ref: 'fixture-loop', evidence: 'tick 17 stalled', count: 1, submitted: Date.parse(at) };
    writeFileSync(join(dir, 'failure-inbox.jsonl'), JSON.stringify(incident) + '\n');
    const goal = { id, version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0', title: 'RECOVERY loop failure',
      done: 'Investigate and repair', route: 'goal', why: '', status: 'verified', attempts: 0, at, triedHosts: [],
      files: ['src/kit/failure-inbox/index.ts'], goal: 'Investigate and repair\n\n## CONTRACT\n' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const sent: BatchGoalRow[] = [];
    const head = 'a'.repeat(40);
    let host = 'sim-first';
    const ports: ConductorPorts = {
      ...liveGoalFactPorts(dir), cellBodies: () => new Map(),
      boards: () => [], throughput: () => ({ lands: null, target: null }), boardList: () => [], boardSet: () => false,
      brain: async () => null, hosts: () => [host], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
      launch(h, _batch, rows) {
        assert.equal(h, host);
        sent.push(...rows);
        return { ok: true, detail: 'started' };
      },
      readBatch(h) {
        assert.equal(h, 'sim-replacement');
        return JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [
          { id, state: 'done', summary: `CHILD_RESULT ${id} pr=50114 head=${head}` },
        ] });
      },
      prView: pr => pr === 50114 ? { state: 'OPEN', head, isDraft: true } : null,
      pregateStart: () => { throw Error('Unexpected pregate'); }, pregatePoll: () => null, prReady: () => false, mail: () => false,
    };
    const p = loadFleetConductorPolicy();
    const d = { dir, runId: 'sim', now: new Date(at), ports, policy: { ...p, yield: { ...p.yield, explorationShare: 0, subagentShare: 0 } } };
    assert.equal(nodePlace(d).outcome, 'placed');
    host = 'sim-replacement';
    d.now = new Date('2026-12-22T05:00:00Z');
    nodeHarvest(d);
    const retry = readLedger(d);
    assert.deepEqual(Object.values(retry.batches).map(b => b.state), ['lost']);
    assert.equal(retry.goals[id]?.status, 'verified');
    assert.equal(retry.goals[id]?.attempts, 0);
    assert.equal(nodePlace(d).outcome, 'placed');
    assert.equal(sent.length, 2);
    for (const row of sent) {
      assert.equal(row.id, id);
      assert.deepEqual(row.files, ['src/kit/failure-inbox/index.ts']);
      assert.match(row.goal, /Synthetic loop stopped.*fixture-loop.*tick 17 stalled/);
    }
    const result = nodeHarvest(d);
    assert.deepEqual(result.queued, [50114]);
    assert.equal(readLedger(d).goals[id]?.pr, 50114);
    assert.deepEqual(nodeHarvest(d).queued, []);
    recorder.event('recovery.harvest', { launches: sent.length, queued: result.queued });
    return { ok: true };
  },
}];
