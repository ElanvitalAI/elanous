import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-AD5DEC4C6C2B7AF2E193';
const testFile = 'src/seat/model-by-difficulty-sim.test.ts';
const name = 'easy tier under the Z.ai glm quota > only GLM in the plan · review → none (GLM never returned)';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-AD5DEC4C6C2B7AF2E193-PROOF',
  title: 'Model quota test runs and recovery is retried and harvested',
  async run(ctx) {
    // Run the real focused test, not a fabricated green receipt.
    const result = spawnSync('bun', ['test', testFile], { cwd: process.cwd(), encoding: 'utf8' });
    const output = (result.stdout ?? '') + (result.stderr ?? '');
    assert.equal(result.status, 0, output);
    assert.match(output, /\b[1-9]\d* pass\b/);
    assert.match(output, /\b0 fail\b/);

    const dir = join(ctx.universeRoot, 'loop-agents/fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-21T10:50:00Z');
    const ref = `${testFile} > ${name}`;
    const brief = JSON.stringify({ line: ref, ref, evidence: '', id: '7AF20F3CE5E14A1456FE-2480', count: 1 });
    const goal: GoalRow = { id, version: '0.4.25', kind: 'implement', world: 'ops', priority: 'P0', title: 'RECOVERY test failure', done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.', route: 'goal', external: true, why: 'failure-inbox 7AF20F3CE5E14A1456FE-2480', status: 'placed', host: 'first', batch: 'first', goal: 'Reproduce first. Failure inbox row: ' + brief, contract: simCellContract(id), attempts: 0, at: now.toISOString(), triedHosts: ['first'], files: [testFile] };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first: { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' } }, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'supervisors' }, spot: {} }, limited: {} }));
    const sent: BatchGoalRow[] = [];
    const unexpected = () => { throw Error('Unexpected external call'); };
    // Simulated open PR exercises the repair branch; it is not a live PR.
    const pr = 42, head = 'a'.repeat(40);
    const ports: ConductorPorts = {
      boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
      pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
      brain: async () => 'Reproduce first.', hosts: () => ['second'], preemptible: () => false,
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
      readBatch: host => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [host === 'first' ? { id, state: 'failed', summary: 'test failure — capsule boundary: no envelope written — terminal aborted' } : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }] }),
      prView: p => p === pr ? { state: 'OPEN', isDraft: false, head } : null,
    };
    const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
    nodeHarvest(d);
    nodeAutopsy(d);
    assert.equal(readLedger(d).goals[id]?.cls, 'aborted');
    assert.equal(readLedger(d).goals[id]?.attempts, 1);
    await nodeWrite(d);
    nodeVerify(d);
    assert.equal(nodePlace(d).outcome, 'placed');
    assert.equal(readLedger(d).goals[id]?.host, 'second');
    assert.deepEqual(sent.map(g => g.files), [[testFile]]);
    assert.ok(sent[0]!.goal.startsWith(goal.goal!));
    assert.deepEqual(nodeHarvest(d).queued, [pr]);
    assert.equal(readLedger(d).goals[id]?.pr, pr);
    assert.equal(readLedger(d).goals[id]?.status, 'done');
    ctx.recorder.event('recovery.test-failure', { simulatedPr: pr, host: 'second' });
    return { ok: true };
  },
}];
