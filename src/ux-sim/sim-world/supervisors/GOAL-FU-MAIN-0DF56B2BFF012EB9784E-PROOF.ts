import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-0DF56B2BFF012EB9784E';
const incident = 'B1CE6ED043EC0F5C87BA-50397';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const REGRESSION_PATTERN = [
  'uses origin and preserves a slash-containing reused PR base when no remote has that name',
  'marks a reused PR base as unavailable without changing successful merge status when its lookup fails',
  'returns nonzero when the post-merge gate of the known first parent fails, and keeps the required ledger',
].join('|');

// C1 runs the three named #50397 regression tests in test/cli/pr-cli.test.ts, not the full file.
export function verifyPrCliRegressionsGreen(root: string): { ok: true } | { ok: false; diff: string } {
  const fakeHome = join(root, 'fake-home');
  const prodTmp = join(fakeHome, '.elanous', 'worker-tmp');
  mkdirSync(prodTmp, { recursive: true });
  const run = spawnSync('bun', ['test', 'test/cli/pr-cli.test.ts', '-t', REGRESSION_PATTERN], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, HOME: fakeHome, TMPDIR: prodTmp },
  });
  const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
  if (run.status === 0 && /\b3 pass\b/.test(output) && /\b0 fail\b/.test(output)) return { ok: true };
  return {
    ok: false,
    diff: `bun test exit ${run.status}\n${(run.stdout ?? '').slice(-2000)}\n${(run.stderr ?? '').slice(-2000)}`,
  };
}

export async function verifyConductorRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-28T05:17:00Z');
  const head = 'd17f8abd4d391abaa47ee155d124c215a426246f';
  const pr = 50397;
  const report = {
    id: incident,
    kind: 'test',
    ref: 'test/cli/pr-cli.test.ts',
    line: 'test failure',
    by: 'pregate',
    evidence: 'RED on main: ELANOUS_TRACK isolation and post-merge gate fixture (#50397)',
    status: 'routed',
    cell: id,
    goalId: id,
    count: 1,
    submitted: 1798402620000,
  };
  writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  const brief = JSON.stringify({
    line: report.line,
    ref: report.ref,
    evidence: report.evidence,
    id: report.id,
    count: report.count,
  });
  const goal: GoalRow = {
    id,
    version: '0.4.31',
    kind: 'implement',
    world: 'supervisors',
    priority: 'P0',
    title: 'RECOVERY test failure ' + incident,
    done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.',
    route: 'goal',
    external: true,
    why: 'failure-inbox ' + incident,
    status: 'placed',
    host: 'first',
    batch: 'first',
    goal: 'Reproduce first. Failure inbox row: ' + brief,
    contract: simCellContract(id),
    attempts: 0,
    at: now.toISOString(),
    triedHosts: ['first'],
    files: ['test/cli/pr-cli.test.ts'],
  };
  const peerGoals = {
    'PEER-1': { ...goal, id: 'PEER-1', status: 'done', external: false, files: [] },
    'PEER-2': { ...goal, id: 'PEER-2', status: 'done', external: false, files: [] },
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id, 'PEER-1', 'PEER-2'], executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal, ...peerGoals }, batches: { first }, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'supervisors' }, spot: {} }, limited: {} }));
  const sent: BatchGoalRow[] = [];
  const unexpected = () => { throw Error('Unexpected external call'); };
  const ports: ConductorPorts = {
    boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
    pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
    brain: async () => 'Reproduce first.',
    hosts: () => ['second'],
    preemptible: () => false,
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
    readBatch: host => JSON.stringify({
      plan: { slots: { slots: 1 } },
      envelopes: host === 'first'
        ? [
            { id, state: 'failed', summary: 'test failure — capsule boundary: no envelope written — terminal aborted' },
            { id: 'PEER-1', state: 'done', summary: 'ok' },
            { id: 'PEER-2', state: 'done', summary: 'ok' },
          ]
        : [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }],
    }),
    prView: p => p === pr ? { state: 'OPEN', isDraft: false, head } : null,
  };
  const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodeHarvest(d);
  nodeAutopsy(d);
  assert.equal(readLedger(d).goals[id]?.status, 'verified');
  assert.equal(readLedger(d).goals[id]?.cls, 'aborted');
  assert.equal(readLedger(d).goals[id]?.attempts, 1);
  await nodeWrite(d);
  nodeVerify(d);
  const place = nodePlace(d);
  assert.equal(place.outcome, 'placed', JSON.stringify(place));
  assert.equal(readLedger(d).goals[id]?.host, 'second');
  assert.deepEqual(sent.map(g => g.files), [['test/cli/pr-cli.test.ts']]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  assert.match(sent[0]!.goal, /"line":"test failure","ref":"test\/cli\/pr-cli\.test\.ts"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-0DF56B2BFF012EB9784E-PROOF',
  title: 'All three #50397 pr-cli regressions pass and the conductor re-places and harvests a simulated open PR',
  async run(ctx) {
    const c1 = verifyPrCliRegressionsGreen(ctx.universeRoot);
    if (!c1.ok) {
      return simWorldFailure(c1.diff, 'GOAL-FU-MAIN-0DF56B2BFF012EB9784E-PROOF pr-cli.test.ts failed');
    }
    ctx.recorder.event('pr-cli.regressions', { ok: true, count: 3 });
    const conductor = await verifyConductorRecovery(ctx.universeRoot);
    ctx.recorder.event('recovery.test-failure', conductor);
    return { ok: true };
  },
}];
