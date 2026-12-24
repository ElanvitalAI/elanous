import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-2CC5709421F982CE4621';
const file = 'src/llm/brain-relay/brain-door.sim.test.ts';
const incident = '9DD28F73436A9EFD1B4D-2529';
const ref = `${file} > BRAIN-DOOR core scenes > B3 HQ uses the relay with all and its own brain with remote`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-2CC5709421F982CE4621-PROOF',
  title: 'Brain door recovery: focused test, pinned retry, simulated PR harvest',
  async run(ctx) {
    // C1 checks the real test; an exit with no tests, timeout, or a failure cannot pass.
    const repo = resolve(import.meta.dir, '../../../..');
    const result = spawnSync(process.execPath, ['test', file], { cwd: repo, encoding: 'utf8', timeout: 240_000 });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    const pass = /(?:^|\n)\s*(\d+) pass\s*\n\s*0 fail\b/m.exec(output);
    ctx.recorder.event('recovery.test', { status: result.status, pass: pass ? Number(pass[1]) : null, error: result.error?.message ?? null });
    if (result.status !== 0 || !pass || Number(pass[1]) < 7) return simWorldFailure('Focused brain-door test failed or did not run all scenes', output.slice(-4000));

    const dir = join(ctx.universeRoot, 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T12:00:00Z');
    const goal: GoalRow = { id, version: '0.4.26', kind: 'implement', world: 'ops', priority: 'P0',
      title: `RECOVERY test failure ${incident}`, done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.',
      route: 'goal', external: true, why: `failure-inbox ${incident}`, status: 'placed', host: 'first', batch: 'first',
      goal: `Reproduce first. Failure inbox row: ${ref}`, contract: simCellContract(id), attempts: 0, at: now.toISOString(), triedHosts: ['first'], files: [file] };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first: { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' } }, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'supervisors' }, spot: {} }, limited: {} }));
    const sent: BatchGoalRow[] = [];
    const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const pr = 49232; // Synthetic PR: this does not assert that a live PR exists.
    const unexpected = () => { throw Error('Unexpected external call'); };
    const ports: ConductorPorts = {
      boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
      pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
      brain: async () => 'Reproduce first.', hosts: () => ['second'], preemptible: () => false,
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
      readBatch: host => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [host === 'first'
        ? { id, state: 'failed', summary: 'test failure — capsule boundary: no envelope written — terminal aborted' }
        : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }] }),
      prView: p => p === pr ? { state: 'OPEN', isDraft: false, head } : null,
    };
    const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
    nodeHarvest(d); nodeAutopsy(d);
    assert.equal(readLedger(d).goals[id]?.status, 'verified');
    assert.equal(readLedger(d).goals[id]?.cls, 'aborted');
    assert.equal(readLedger(d).goals[id]?.attempts, 1);
    await nodeWrite(d); nodeVerify(d);
    assert.equal(nodePlace(d).outcome, 'placed');
    assert.equal(readLedger(d).goals[id]?.host, 'second');
    assert.deepEqual(sent.map(g => g.files), [[file]]);
    assert.ok(sent[0]?.goal.startsWith(goal.goal!));
    ctx.recorder.event('recovery.retry', { host: 'second', files: sent[0]?.files, attempts: readLedger(d).goals[id]?.attempts });
    assert.deepEqual(nodeHarvest(d).queued, [pr]);
    const ledger = readLedger(d);
    assert.equal(ledger.goals[id]?.status, 'done');
    assert.equal(ledger.goals[id]?.pr, pr);
    assert.equal(ledger.pregates[String(pr)]?.state, 'queued');
    ctx.recorder.event('recovery.harvest', { status: ledger.goals[id]?.status, pr: ledger.goals[id]?.pr, pregate: ledger.pregates[String(pr)]?.state });
    return { ok: true };
  },
}];
