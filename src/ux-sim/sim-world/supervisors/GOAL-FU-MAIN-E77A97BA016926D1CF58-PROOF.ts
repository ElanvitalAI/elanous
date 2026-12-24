import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';
import { replayLandingAttribution } from './LAND-ATTRIBUTION-TRAILER.js';

const id = 'FU-MAIN-E77A97BA016926D1CF58';
const testFile = 'src/kit/land-attribution/land-attribution-trailer.test.ts';
const testName = 'fed KPI attributes landed PRs by hand kind, landing route, and age';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-E77A97BA016926D1CF58-PROOF',
  title: 'Landing attribution repair survives capsule retry and a simulated open PR harvest',
  async run(ctx) {
    const result = replayLandingAttribution(join(ctx.universeRoot, 'attribution'), 1);
    assert.equal(result.summary.total, 3);
    for (const row of ['| hand | direct | 1 | 30.0 min |', '| harness-ta | train | 1 | 30.0 min |', '| hand | Unmeasured | 2 | Unmeasured |', '| unidentified | Unmeasured | 1 | Unmeasured |']) assert.ok(result.table.includes(row), row);
    assert.ok(result.emptyTable.includes('| Author kind | Path | Landings | Mean PR age |'));
    assert.ok(result.unavailableTable.includes('Landing contributions: Unmeasured'));

    const dir = join(ctx.universeRoot, 'loop-agents/fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-21T10:50:00Z');
    const ref = `${testFile} > ${testName}`;
    const brief = JSON.stringify({ line: ref, ref, evidence: '', id: '26AF2F3EBFE8CB887F75-2458', count: 1 });
    const goal: GoalRow = { id, version: '0.4.25', kind: 'implement', world: 'ops', priority: 'P0', title: 'RECOVERY test failure', done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.', route: 'goal', external: true, why: 'failure-inbox 26AF2F3EBFE8CB887F75-2458', status: 'placed', host: 'first', batch: 'first', goal: 'Reproduce first. Failure inbox row: ' + brief, contract: simCellContract(id), attempts: 0, at: now.toISOString(), triedHosts: ['first'], files: [testFile] };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first: { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' } }, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'supervisors' }, spot: {} }, limited: {} }));
    const sent: BatchGoalRow[] = [];
    const unexpected = () => { throw Error('Unexpected external call'); };
    // PR and head are fixtures, not a claim that a live PR exists.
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
    ctx.recorder.event('recovery.test-failure', { simulatedPr: pr, host: 'second', attributionRows: 4 });
    return { ok: true };
  },
}];
