import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-537A31FB18B94D7A5F1A';
const incident = '4D17BD737EC9C50F585B-2845';
const file = 'scripts/release-loop/version-node.test.ts';
const testName = 'dev-bump runs the real CLI draft, ready, and pinned merge path against only a fake GitHub boundary';
const root = resolve(import.meta.dir, '../../../..');

async function recovery(rootDir: string) {
  const dir = join(rootDir, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T11:30:00Z');
  const head = 'abcdef1234567890abcdef1234567890abcdef12';
  const pr = 424;
  const report = { id: incident, kind: 'test', ref: `${file} > ${testName}`,
    line: 'test failure', by: 'simulated-inbox', evidence: 'simulated initial test failure', status: 'routed',
    cell: id, goalId: id, count: 1, submitted: 1798024400000 };
  writeFileSync(join(rootDir, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  const goal: GoalRow = { id, version: '0.4.25', kind: 'implement', world: 'supervisors', priority: 'P0',
    title: 'RECOVERY test failure ' + incident,
    done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.',
    route: 'goal', external: true, why: 'failure-inbox ' + incident, status: 'placed', host: 'first', batch: 'first',
    goal: 'Reproduce first. Failure inbox row: ' + JSON.stringify(report), contract: simCellContract(id),
    attempts: 0, at: now.toISOString(), triedHosts: ['first'], files: [file] };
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
  assert.equal(readLedger(d).goals[id]?.status, 'verified');
  assert.equal(readLedger(d).goals[id]?.cls, 'aborted');
  assert.equal(readLedger(d).goals[id]?.attempts, 1);
  await nodeWrite(d);
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  assert.equal(readLedger(d).goals[id]?.host, 'second');
  assert.deepEqual(sent.map(g => g.files), [[file]]);
  assert.ok(sent[0]?.goal.includes(incident));
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  return { host: 'second', pr, simulated: true };
}

// Both engines run in the same sandbox process. The expensive external CLI proof is
// engine-independent; run it once per sandbox, while each engine exercises recovery itself.
let namedTestResult: { status: number | null; output: string; xml: string } | undefined;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-537A31FB18B94D7A5F1A-PROOF',
  title: 'Named release test, recovery re-placement, and simulated open PR harvest',
  async run(ctx) {
    if (!namedTestResult) {
      const home = join(ctx.universeRoot, 'test-home');
      mkdirSync(home, { recursive: true });
      const report = join(ctx.universeRoot, 'named-test.xml');
      const result = spawnSync(process.execPath, ['test', file, '--test-name-pattern', testName,
        '--reporter=junit', `--reporter-outfile=${report}`],
        { cwd: root, env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 180_000 });
      const output = (result.stdout ?? '') + (result.stderr ?? '') + (result.error ? String(result.error) : '');
      let xml = '';
      try { xml = readFileSync(report, 'utf8'); } catch { /* missing receipt is a failure */ }
      namedTestResult = { status: result.status, output, xml };
    }
    const { status, output, xml } = namedTestResult;
    if (status !== 0 || !/\b[1-9]\d* pass\b/.test(output) || !/\b0 fail\b/.test(output) || !xml.includes(`name="${testName}"`)) {
      return simWorldFailure('Named test must execute and pass with its JUnit receipt.\n' + output, 'Named regression failed or was not run');
    }
    ctx.recorder.event('recovery.test-failure', await recovery(ctx.universeRoot));
    return { ok: true };
  },
}];