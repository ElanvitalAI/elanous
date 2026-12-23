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

const id = 'FU-MAIN-88E2A1F3B734F6635F65';
const incident = '21D71DFFAEB7F9334ED2-2145';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');

// FU-MAIN-88E2A1F3B734F6635F65 · RECOVERY test failure 21D71DFFAEB7F9334ED2-2145 · PR #51882 (39302b47d6aa).
// C1: src/agent-mission/driver-workdir.test.ts passes under bun test preload isolation (with HOME/TMPDIR
//     inside prodInstanceRoot so preload-isolation redirects TMPDIR into the checkout), because #51882
//     provisions the shipped account policy + fixture `team` login home and stops git discovery above
//     the out-of-repo workdir fixture with GIT_CEILING_DIRECTORIES.
// E1: FU-MAIN-88E2A1F3B734F6635F65 is placed again after its first capsule failed.
// U1: The fleet conductor harvests FU-MAIN-88E2A1F3B734F6635F65 with PR #51882 open.
export function verifyDriverWorkdirTestGreen(root: string): { ok: true } | { ok: false; diff: string } {
  const fakeHome = join(root, 'fake-home');
  const prodTmp = join(fakeHome, '.elanous', 'worker-tmp');
  mkdirSync(prodTmp, { recursive: true });
  const run = spawnSync('bun', ['test', 'src/agent-mission/driver-workdir.test.ts'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, HOME: fakeHome, TMPDIR: prodTmp },
  });
  if (run.status === 0) return { ok: true };
  return {
    ok: false,
    diff: `bun test exit ${run.status}\n${(run.stdout ?? '').slice(-2000)}\n${(run.stderr ?? '').slice(-2000)}`,
  };
}

export async function verifyConductorRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T11:30:00Z');
  const head = '39302b47d6aa26292780389cbe610513f961e9af';
  const pr = 51882;
  const report = {
    id: incident,
    kind: 'test',
    ref: 'src/agent-mission/driver-workdir.test.ts',
    line: 'test failure',
    by: 'pregate',
    evidence: 'RED on main: Codex launch refused: account policy unavailable',
    status: 'routed',
    cell: id,
    goalId: id,
    count: 1,
    submitted: 1798020952000,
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
    version: '0.4.25',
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
    files: ['src/agent-mission/driver-workdir.test.ts'],
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first }, pregates: {} }));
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
      envelopes: [host === 'first'
        ? { id, state: 'failed', summary: 'test failure — capsule boundary: no envelope written — terminal aborted' }
        : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }],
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
  assert.equal(nodePlace(d).outcome, 'placed');
  assert.equal(readLedger(d).goals[id]?.host, 'second');
  assert.deepEqual(sent.map(g => g.files), [['src/agent-mission/driver-workdir.test.ts']]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  assert.match(sent[0]!.goal, /"line":"test failure","ref":"src\/agent-mission\/driver-workdir\.test\.ts"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-88E2A1F3B734F6635F65-PROOF',
  title: 'driver-workdir.test.ts passes under preload isolation and FU-MAIN-88E2A1F3B734F6635F65 re-places after abort and harvests with PR #51882 open',
  async run(ctx) {
    const c1 = verifyDriverWorkdirTestGreen(ctx.universeRoot);
    if (!c1.ok) {
      return simWorldFailure(c1.diff, 'GOAL-FU-MAIN-88E2A1F3B734F6635F65-PROOF driver-workdir.test.ts failed');
    }
    ctx.recorder.event('driver-workdir.test', { ok: true });
    const conductor = await verifyConductorRecovery(ctx.universeRoot);
    ctx.recorder.event('recovery.test-failure', conductor);
    return { ok: true };
  },
}];
