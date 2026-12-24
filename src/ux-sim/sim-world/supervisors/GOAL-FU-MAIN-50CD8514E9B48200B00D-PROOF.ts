import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const goalId = 'FU-MAIN-50CD8514E9B48200B00D';
const sceneId = `GOAL-${goalId}-PROOF`;
const name = 'setup prints the non-TTY onboarding refusal without a stack trace, and --non-interactive reports without prompting';
const file = 'src/index.test.ts';
const root = resolve(import.meta.dir, '../../../..');

export function testPassed(status: number | null, output: string): boolean {
  return status === 0 && /\b[1-9]\d* pass\b/.test(output) && /\b0 fail\b/.test(output);
}

async function conductor(rootDir: string) {
  const dir = join(rootDir, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T12:00:00Z');
  // This PR and head are simulated port responses, not a claim about a live publication.
  const pr = 12345, head = '0123456789abcdef0123456789abcdef01234567';
  const report = { id: 'EE56F1865AF57C9455E9-2442', kind: 'test', ref: file, line: name, by: 'pregate', evidence: '', status: 'routed', cell: goalId, goalId, count: 1, submitted: 1798027200000 };
  writeFileSync(join(rootDir, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  const files = [file];
  const goal: GoalRow = {
    id: goalId, version: '0.4.25', kind: 'implement', world: 'supervisors', priority: 'P0',
    title: `RECOVERY test failure ${report.id}`,
    done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.',
    route: 'goal', external: true, why: `failure-inbox ${report.id}`, status: 'placed', host: 'first', batch: 'first',
    goal: `Reproduce first. Failure inbox row: ${JSON.stringify({ line: report.line, ref: report.ref, evidence: report.evidence, id: report.id, count: report.count })}`,
    contract: simCellContract(goalId), attempts: 0, at: now.toISOString(), triedHosts: ['first'], files,
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [goalId], executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goalId]: goal }, batches: { first }, pregates: {} }));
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
      ? { id: goalId, state: 'failed', summary: 'test failure — capsule boundary: no envelope written — terminal aborted' }
      : { id: goalId, state: 'done', summary: `CHILD_RESULT ${goalId} pr=${pr} head=${head}` }] }),
    prView: p => p === pr ? { state: 'OPEN', isDraft: false, head } : null,
  };
  const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodeHarvest(d);
  nodeAutopsy(d);
  assert.equal(readLedger(d).goals[goalId]?.cls, 'aborted');
  assert.equal(readLedger(d).goals[goalId]?.attempts, 1);
  await nodeWrite(d);
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  assert.equal(readLedger(d).goals[goalId]?.host, 'second');
  assert.deepEqual(sent.map(g => g.files), [files]);
  assert.ok(sent[0]!.goal.includes(name));
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[goalId]?.pr, pr);
  assert.equal(readLedger(d).goals[goalId]?.status, 'done');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: sceneId,
  title: 'Recovery: setup test, replacement capsule and open-PR harvest',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'test-home');
    mkdirSync(home, { recursive: true });
    const result = spawnSync('bun', ['test', file, '--test-name-pattern', name], {
      cwd: root, env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 120_000,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (!testPassed(result.status, output)) return simWorldFailure(`exit=${result.status}; error=${result.error?.message ?? 'none'}\n${output.slice(-5000)}`, `${sceneId}: named test failed or did not run`);
    await conductor(ctx.universeRoot);
    ctx.recorder.event('recovery.test-and-conductor', { testFile: file, testName: name, rePlacement: true, harvest: 'simulated-open-pr' });
    return { ok: true };
  },
}];
