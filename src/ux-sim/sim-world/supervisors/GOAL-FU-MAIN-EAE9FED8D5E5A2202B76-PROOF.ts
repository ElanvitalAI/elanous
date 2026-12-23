import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-EAE9FED8D5E5A2202B76';
const incident = 'F802EB1A0B63FE3AAF64-2079';
const TEST_FILE = 'src/self-implement/capsule-child-codex-resolve.test.ts';

// FU-MAIN-EAE9FED8D5E5A2202B76 · RECOVERY test failure F802EB1A0B63FE3AAF64-2079 · PR #51742 (cf6e25102d).
// C1: src/self-implement/capsule-child-codex-resolve.test.ts runs green on main (updated expectations
// after CAPSULE-LIVE-BRAIN-PARITY / CHILD-HARNESS-BRAIN-ANY and stripping ELANOUS_PAID_FALLBACK).
// E1: FU-MAIN-EAE9FED8D5E5A2202B76 is placed again after its first capsule failed (terminal aborted, evidence kept).
// U1: The fleet conductor harvests FU-MAIN-EAE9FED8D5E5A2202B76 with PR #51742 open.
export function verifyCapsuleChildCodexResolve(): { ok: true } | { ok: false; diff: string } {
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const run = spawnSync('bun', ['test', TEST_FILE], {
    cwd: repo,
    encoding: 'utf8',
    timeout: 120_000,
  });
  if (run.status === 0) return { ok: true };
  return {
    ok: false,
    diff: `bun test exit ${run.status}\n${(run.stdout ?? '').slice(-2000)}\n${(run.stderr ?? '').slice(-2000)}`,
  };
}

export async function testFailureRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T11:30:00Z');
  const head = 'cf6e25102d4b514b774c78b90953a4853d3f9f4b';
  const pr = 51742;
  const report = {
    id: incident,
    kind: 'test',
    ref: `${TEST_FILE} > fleet implement PTY boot`,
    line: 'test failure',
    by: 'pregate:pregate-light-f802eb1a0b63fe3a',
    evidence: 'pregate-light-f802eb1a0b63fe3a: RED on base head',
    status: 'routed',
    cell: id,
    goalId: id,
    count: 1,
    submitted: 1798024400000,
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
    files: [TEST_FILE],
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
  assert.deepEqual(sent.map(g => g.files), [[TEST_FILE]]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  assert.match(sent[0]!.goal, /"id":"F802EB1A0B63FE3AAF64-2079"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-EAE9FED8D5E5A2202B76-PROOF',
  title: 'capsule-child-codex-resolve passes on main, and FU-MAIN-EAE9FED8D5E5A2202B76 is re-placed after abort and harvested with PR #51742 open',
  async run(ctx) {
    const testResult = verifyCapsuleChildCodexResolve();
    if (!testResult.ok) {
      return simWorldFailure(testResult.diff, 'GOAL-FU-MAIN-EAE9FED8D5E5A2202B76-PROOF capsule-child-codex-resolve test failed');
    }
    ctx.recorder.event('capsule-child-codex-resolve.test', { ok: true });
    ctx.recorder.event('recovery.test-failure', await testFailureRecovery(ctx.universeRoot));
    return { ok: true };
  },
}];
