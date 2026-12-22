import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger, loadFleetConductorPolicy, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-RECOVERY-54DD82BEA4D667A5A31E-1315';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Retry a recovery capsule with HQ evidence and harvest its open PR once',
  async run({ universeRoot: root, recorder }) {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const at = '2026-12-22T04:00:00.000Z';
    const goal: GoalRow = { id, version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0',
      title: 'RECOVERY loop failure 54DD82BEA4D667A5A31E-1315', done: 'Investigate the reported failure, repair its cause and verify with a regression test.',
      route: 'goal', why: 'recovery', status: 'verified', attempts: 0, triedHosts: [], at,
      goal: id + ' — implement\n\n## CONTRACT\n', brain: 'template' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
    const policy = loadFleetConductorPolicy();
    const sent: string[] = [];
    const head = 'b'.repeat(40);
    const ports: ConductorPorts = {
      ...liveGoalFactPorts(root), cellBodies: () => new Map(),
      boards: () => ['0.4.24'], throughput: () => ({ lands: 5, target: 20 }), boardList: () => [], boardSet: () => true,
      brain: async () => null, hosts: purpose => purpose === 'ta-launch' ? ['hand-a', 'hand-b'] : [],
      accountPin: () => ({ account: null, why: 'sim' }), preemptible: () => false,
      launch: (_host, _batch, rows) => { sent.push(rows[0]!.goal); return { ok: true, detail: 'started' }; },
      readBatch: () => 'batch\n' + JSON.stringify({ plan: { slots: { slots: 1 } },
        envelopes: [{ id, state: 'failed', summary: 'Tool budget exhausted searching for missing failure record' }] }),
      missionAvailable: () => ({ door: 'native', why: 'sim' }),
      launchMission: (_host, _batch, text) => { sent.push(text); return { ok: true, id: 'm-1' }; },
      readMission: () => ({ status: 'done', summary: `CHILD_RESULT ${id} pr=45131 head=${head}` }),
      prView: pr => pr === 45131 ? { state: 'OPEN', head, isDraft: true } : null,
      pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prReady: () => true, mail: () => false,
    };
    const tick = (minute: number) => ({ dir, ports, now: new Date(Date.parse(at) + minute * 60_000), runId: 'sim',
      policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } } });
    assert.equal(nodePlace(tick(0)).outcome, 'placed');
    assert.doesNotMatch(sent[0]!, /Failure record/);
    nodeHarvest(tick(1));
    assert.equal(readLedger(tick(1)).goals[id]?.status, 'autopsy');
    nodeAutopsy(tick(1));
    assert.equal(readLedger(tick(1)).goals[id]?.attempts, 1);

    // Synthetic HQ revision becomes available between placements. The stored goal still lacks the record.
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ id: '54DD82BEA4D667A5A31E-1315',
      status: 'routed', kind: 'loop', line: 'Synthetic loop tick failed', ref: 'fixture-loop', evidence: 'run=fixture-17' }) + '\n');
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
    assert.equal(nodePlace(tick(2)).outcome, 'placed');
    assert.equal(sent.length, 2);
    assert.match(sent[1]!, /Failure record.*Synthetic loop tick failed.*fixture-loop.*run=fixture-17/);
    assert.deepEqual(nodeHarvest(tick(3)).queued, [45131]);
    assert.deepEqual(nodeHarvest(tick(4)).queued, []);
    const ledger = readLedger(tick(4));
    assert.equal(ledger.goals[id]?.status, 'done');
    assert.equal(ledger.goals[id]?.pr, 45131);
    assert.equal(ledger.pregates['45131']?.state, 'queued');
    recorder.event('recovery-retry', { launches: sent.length, pr: ledger.goals[id]?.pr });
    return { ok: true };
  },
}];
