import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-D2818D19D2E81ABA670B';
const base = 'c3a6a329283e17bda19c115f5e643827e35a9b1f';
const testFile = 'test/loop-agent-contract.test.ts';
const name = 'RFC names every requested section and includes a mermaid map';
const root = resolve(import.meta.dir, '../../../..');

function testRepair() {
  const dir = mkdtempSync(join(tmpdir(), 'loop-contract-proof-'));
  try {
    const clone = spawnSync('git', ['clone', '--quiet', '--shared', '--no-hardlinks', root, dir], { encoding: 'utf8' });
    assert.equal(clone.status, 0, clone.stderr);
    symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
    const run = () => spawnSync('bun', ['test', testFile], { cwd: dir, encoding: 'utf8', timeout: 120_000 });
    const green = run();
    const greenOutput = green.stdout + green.stderr;
    assert.equal(green.status, 0, greenOutput);
    assert.match(greenOutput, /\b11 pass\b/);
    assert.match(greenOutput, /\b0 fail\b/);
    const original = spawnSync('git', ['show', `${base}:${testFile}`], { cwd: dir, encoding: 'utf8' });
    assert.equal(original.status, 0, original.stderr);
    writeFileSync(join(dir, testFile), original.stdout);
    const red = run();
    const redOutput = red.stdout + red.stderr;
    assert.equal(red.status, 1, redOutput);
    assert.ok(redOutput.includes(name), redOutput);
    assert.match(redOutput, /\b10 pass\b/);
    assert.match(redOutput, /\b1 fail\b/);
    assert.ok(redOutput.includes('RFC-the-loop-agent-is-an-asset-not-an-edge-2026-09-17.md'), redOutput);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function conductor(rootDir: string) {
  const dir = join(rootDir, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T10:15:00Z');
  const pr = 12345, head = 'a'.repeat(40);
  const goal: GoalRow = { id, version: '0.4.25', kind: 'implement', world: 'supervisors', priority: 'P0', title: id,
    done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.',
    route: 'goal', external: true, why: 'failure-inbox 1A7703F57FCD0AC02A15-2797', status: 'placed', host: 'first', batch: 'first',
    goal: `Reproduce first: ${testFile} > ${name}`, contract: simCellContract(id), attempts: 0, at: now.toISOString(), triedHosts: ['first'], files: [testFile] };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first: { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' } }, pregates: {} }));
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
      ? { id, state: 'failed', summary: 'capsule boundary: no envelope written — terminal aborted' }
      : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }] }),
    prView: n => n === pr ? { state: 'OPEN', isDraft: false, head } : null,
  };
  const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodeHarvest(d);
  nodeAutopsy(d);
  assert.equal(readLedger(d).goals[id]?.status, 'verified');
  assert.equal(readLedger(d).goals[id]?.attempts, 1);
  await nodeWrite(d);
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  assert.equal(readLedger(d).goals[id]?.host, 'second');
  assert.deepEqual(sent.map(g => g.files), [[testFile]]);
  assert.ok(sent[0]?.goal.includes(name));
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-D2818D19D2E81ABA670B-PROOF',
  title: 'Loop contract repair, failed capsule replacement, and open PR harvest',
  async run(ctx) {
    testRepair();
    await conductor(ctx.universeRoot);
    ctx.recorder.event('loop-contract.recovery-proof', { base, testFile, replacement: 'second', simulatedOpenPr: 12345 });
    return { ok: true };
  },
}];
