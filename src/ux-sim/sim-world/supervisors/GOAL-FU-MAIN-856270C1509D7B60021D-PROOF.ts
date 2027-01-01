import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadReviewHoldPolicy, reviewAdmission } from '../../../land-graph/review-hold.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-856270C1509D7B60021D';
const head = '290b493a4de814b2cfb08ee0da76bbed2e209c9a';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-856270C1509D7B60021D-PROOF',
  title: 'Open core failure requires rereview and the failed recovery is re-placed and harvested',
  async run(ctx) {
    const admission = reviewAdmission({
      pr: 52783, head: 'b'.repeat(40), title: 'fix: review hold', labels: [], files: ['src/land-graph/plan.ts'], landHold: null,
      pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 }, postLand: true,
      reviews: [{ head: 'a'.repeat(40), verdict: 'FAIL', reviewer: 'terra', at: '2026-12-18T03:00:00Z', security: 0, must: 1, proof: { findings: [{ text: 'A core defect remains', class: 'core' }] } }],
      waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'new diff' }),
    }, loadReviewHoldPolicy());
    assert.equal(admission.admit, false);
    assert.equal(admission.cls, 'review-required');
    assert.equal(admission.openCore, true);
    assert.equal(admission.why, 'FAIL-HISTORY-CORE-REREVIEW: core fix awaiting delta verdict — review FAIL by terra on aaaaaaaaaaaa left core open · this head has no verdict yet (the absence delegation does not admit it)');
    ctx.recorder.event('review-admission', admission);

    const root = ctx.universeRoot;
    const dir = join(root, 'loop-agents/fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T12:00:00Z');
    const files = ['src/land-graph/review-hold.ts'];
    const report = { id: '32A3F013', kind: 'test', ref: 'src/land-graph/review-fail-history-rereview.test.ts > the real admission door holds an unreviewed new head after an open core failure', line: 'test failure', by: 'pregate', evidence: 'RED on base head', status: 'routed', cell: id, goalId: id, count: 1, submitted: 1798026000000 };
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
    const goal: GoalRow = { id, version: '0.4.24', kind: 'implement', world: 'supervisors', priority: 'P0', title: 'RECOVERY test failure 32A3F013', done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.', route: 'goal', external: true, why: 'failure-inbox 32A3F013', status: 'placed', host: 'first', batch: 'first', goal: 'Reproduce first. Failure inbox row: ' + JSON.stringify(report), contract: simCellContract(id), attempts: 0, at: now.toISOString(), triedHosts: ['first'], files };
    // Two other completed goals keep this isolated failure below the fleet-wide mass threshold.
    const previous = { id: 'previous', host: 'other', at: now.toISOString(), state: 'done', goals: ['OTHER-1', 'OTHER-2'], executionPath: 'capsule' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { previous, first: { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' } }, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'supervisors' }, spot: {} }, limited: {} }));
    const sent: BatchGoalRow[] = [];
    const unexpected = () => { throw Error('Unexpected external call'); };
    const ports: ConductorPorts = {
      boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
      pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
      brain: async () => 'Reproduce first.', hosts: () => ['second'], preemptible: () => false,
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
      readBatch: host => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [host === 'first' ? { id, state: 'failed', summary: 'test failure — capsule boundary: no envelope written — terminal aborted' } : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=52754 head=${head}` }] }),
      prView: p => p === 52754 ? { state: 'OPEN', isDraft: false, head } : null,
    };
    const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
    nodeHarvest(d); nodeAutopsy(d);
    assert.equal(readLedger(d).goals[id]?.status, 'verified');
    assert.equal(readLedger(d).goals[id]?.cls, 'aborted');
    assert.equal(readLedger(d).goals[id]?.attempts, 1);
    await nodeWrite(d); nodeVerify(d);
    const placement = nodePlace(d);
    if (placement.outcome !== 'placed') return simWorldFailure(JSON.stringify(placement), 'no verified goal');
    assert.equal(readLedger(d).goals[id]?.host, 'second');
    assert.deepEqual(sent.map(g => g.files), [['src/land-graph/review-hold.ts']]);
    assert.deepEqual(nodeHarvest(d).queued, [52754]);
    assert.equal(readLedger(d).goals[id]?.pr, 52754);
    assert.equal(readLedger(d).goals[id]?.status, 'done');
    assert.deepEqual(nodeHarvest(d).queued, []);
    assert.equal(readLedger(d).goals[id]?.pr, 52754);
    ctx.recorder.event('recovery', { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr });
    return { ok: true };
  },
}];
