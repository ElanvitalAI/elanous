import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-9E52A5954C30026D5A31';
const repo = resolve(import.meta.dir, '../../../..');
const file = 'scripts/ci-typecheck-changed.test.ts';
const suite = 'runGate — 필수 export 필드 추가 시 전체 검사 승격';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: `GOAL-${id}-PROOF`,
  title: 'Recovery checks the named tests and simulates re-placement and harvest',
  async run(ctx) {
    // Run each named test separately: a passing suite with either test missing is not evidence.
    for (const name of ['승격은 기준에 없던 실제 broken consumer를 계속 막는다', '승격은 기준의 무관 진단을 파일명과 수로 보이게 면제한다']) {
      const run = spawnSync(process.execPath, ['test', file, '-t', `${suite} ${name}`], { cwd: repo, encoding: 'utf8', timeout: 120_000 });
      const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
      if (run.status !== 0 || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
        return simWorldFailure(`status=${run.status}; error=${run.error?.message ?? 'none'}\n${output.slice(-4000)}`, `Named test did not run green: ${name}`);
      }
      ctx.recorder.event('recovery.named-test-green', { name, output: output.slice(-500) });
    }

    const dir = join(ctx.universeRoot, 'loop-agents/fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T12:00:00Z');
    const head = '1945f929b1272187402d64eceba232bdb97bcbfc';
    // Synthetic PR only: no actual PR is claimed or opened by this scene.
    const pr = 49884;
    const goal: GoalRow = {
      id, version: '0.4.25', kind: 'implement', world: 'supervisors', priority: 'P0',
      title: 'RECOVERY test failure 18CACD379083DDB782C4-2602',
      done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.',
      route: 'goal', external: true, why: 'failure-inbox 18CACD379083DDB782C4-2602',
      status: 'placed', host: 'first', batch: 'first', goal: `Reproduce first: ${file}`,
      contract: simCellContract(id), attempts: 0, at: now.toISOString(), triedHosts: ['first'], files: [file],
    };
    const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' };
    const ledger = JSON.stringify({ goals: { [id]: goal }, batches: { first }, pregates: {} });
    writeFileSync(join(dir, 'ledger.json'), ledger);
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'supervisors' }, spot: {} }, limited: {} }));
    const sent: BatchGoalRow[] = [];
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
    const greenDir = join(ctx.universeRoot, 'green/loop-agents/fleet-conductor');
    mkdirSync(greenDir, { recursive: true });
    writeFileSync(join(greenDir, 'ledger.json'), ledger);
    const greenPorts: ConductorPorts = { ...ports, readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done', testedGreen: true, summary: `CHILD_RESULT ${id} pr=none test-green ${head} 2 pass 0 fail` }] }) };
    const green = { ...d, dir: greenDir, ports: greenPorts };
    assert.deepEqual(nodeHarvest(green).queued, []);
    assert.equal(readLedger(green).goals[id]?.status, 'done');
    assert.equal(readLedger(green).goals[id]?.greenReceipt, `test green ${head} 2 pass 0 fail`);
    assert.equal(readLedger(green).goals[id]?.pr, undefined);

    nodeHarvest(d);
    nodeAutopsy(d);
    assert.equal(readLedger(d).goals[id]?.status, 'verified');
    assert.equal(readLedger(d).goals[id]?.cls, 'aborted');
    assert.equal(readLedger(d).goals[id]?.attempts, 1);
    await nodeWrite(d);
    nodeVerify(d);
    assert.equal(nodePlace(d).outcome, 'placed');
    assert.equal(readLedger(d).goals[id]?.host, 'second');
    assert.deepEqual(sent.map(row => row.files), [[file]]);
    assert.deepEqual(nodeHarvest(d).queued, [pr]);
    assert.equal(readLedger(d).goals[id]?.pr, pr);
    assert.equal(readLedger(d).goals[id]?.status, 'done');
    ctx.recorder.event('recovery.simulated-replacement-and-pr', { host: 'second', syntheticPr: pr });
    return { ok: true };
  },
}];
