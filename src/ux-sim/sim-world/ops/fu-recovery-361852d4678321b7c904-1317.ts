import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-RECOVERY-361852D4678321B7C904-1317';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Recovery retries carry the latest inbox evidence and file pin through open PR harvest',
  async run({ universeRoot: root, recorder }) {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-22T04:41:00Z');
    const at = now.toISOString();
    // Synthetic inbox revisions exercise the HQ-to-worker handoff. The worker prompt had no incident details.
    const revise = (evidence: string) => appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({
      id: '361852D4678321B7C904-1317', kind: 'loop', status: 'routed', line: 'Synthetic loop stopped', ref: 'fixture-loop', evidence,
    }) + '\n');
    revise('initial observation');
    const goal = { id, version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0', title: 'RECOVERY loop failure',
      done: 'Investigate the reported failure', goal: 'Investigate the reported failure', route: 'goal', status: 'placed',
      batch: 'first', host: 'old-worker', at, attempts: 1, triedHosts: ['old-worker'], files: ['src/fixture.ts'] };
    const first = { id: 'first', host: 'old-worker', goals: [id], state: 'placed', at, account: null };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first }, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const head = 'a'.repeat(40);
    const sent: BatchGoalRow[] = [];
    const unexpected = (): never => { throw new Error('Unexpected conductor call'); };
    const ports: ConductorPorts = {
      boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
      pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected, mail: unexpected,
      failureFacts: liveGoalFactPorts(root).failureFacts,
      hosts: () => ['new-worker'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_host, _batch, rows) => { sent.push(...rows); return { ok: true, detail: 'started' }; },
      readBatch: (_host, batch) => batch === 'first' ? JSON.stringify({ plan: { slots: { slots: 0 } }, envelopes: [] })
        : JSON.stringify({ envelopes: [{ id, state: 'done', summary: 'CHILD_RESULT ' + id + ' pr=731 head=' + head }] }),
      prView: pr => pr === 731 ? { state: 'OPEN', head, isDraft: true } : null,
    };
    const p = loadFleetConductorPolicy();
    const d = { dir, now, runId: 'sim', ports, policy: { ...p, yield: { ...p.yield, explorationShare: 0, subagentShare: 0 } } };
    nodeHarvest(d);
    assert.equal(readLedger(d).batches.first?.state, 'refused');
    assert.equal(readLedger(d).goals[id]?.status, 'verified');
    revise('tick missed on fixture worker');
    assert.equal(nodePlace(d).outcome, 'placed');
    assert.deepEqual(sent.map(row => [row.id, row.files]), [[id, ['src/fixture.ts']]]);
    assert.match(sent[0]!.goal, /Synthetic loop stopped/);
    assert.match(sent[0]!.goal, /tick missed on fixture worker/);
    assert.doesNotMatch(sent[0]!.goal, /initial observation/);
    const { queued } = nodeHarvest(d);
    recorder.event('recovery-retry', { files: sent[0]!.files, queued });
    assert.deepEqual(queued, [731]);
    assert.equal(readLedger(d).goals[id]?.pr, 731);
    return { ok: true };
  },
}];
