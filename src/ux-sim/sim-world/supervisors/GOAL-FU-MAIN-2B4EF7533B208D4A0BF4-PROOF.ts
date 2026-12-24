import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-2B4EF7533B208D4A0BF4';
const file = 'scripts/ci-typecheck-changed.test.ts';
const testName = 'PWA 전용 변경은 빈 root 범위에도 PWA 설정을 실행한다';

export async function recoveryScene(root: string) {
  // Run the actual focused test, not a manufactured result. A failure or missing test fails the scene.
  const test = spawnSync('bun', ['test', file, '--test-name-pattern', testName], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8' });
  const output = test.stdout + test.stderr;
  assert.equal(test.status, 0, `focused test failed or could not run: ${output}`);
  assert.match(output, /\b1 pass\b/);
  assert.match(output, /\b0 fail\b/);

  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T11:30:00Z');
  const head = '0123456789abcdef0123456789abcdef01234567';
  const pr = 12345;
  const goal: GoalRow = {
    id, version: '0.4.25', kind: 'implement', world: 'supervisors', priority: 'P0',
    title: 'RECOVERY test failure 0915C47F0FD50130977F-2580',
    done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.',
    route: 'goal', external: true, why: 'failure-inbox', status: 'placed', host: 'first', batch: 'first',
    goal: `Reproduce first: ${file} > ${testName}`, contract: simCellContract(id), attempts: 0,
    at: now.toISOString(), triedHosts: ['first'], files: [file],
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first }, pregates: {} }));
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
  nodeHarvest(d);
  nodeAutopsy(d);
  assert.equal(readLedger(d).batches.first?.outcomes?.find(o => o.goal === id)?.failureClass, 'aborted');
  assert.equal(readLedger(d).goals[id]?.attempts, 1);
  await nodeWrite(d);
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  assert.equal(readLedger(d).goals[id]?.host, 'second');
  assert.deepEqual(sent.map(g => g.id), [id]);
  assert.deepEqual(sent.map(g => g.files), [[file]]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  return { test: '1 pass 0 fail', retryHost: 'second', simulatedOpenPr: pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-2B4EF7533B208D4A0BF4-PROOF',
  title: 'Focused PWA test and recovery retry with a simulated open PR',
  async run(ctx) {
    ctx.recorder.event('recovery.test-failure', await recoveryScene(ctx.universeRoot));
    return { ok: true };
  },
}];
