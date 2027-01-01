import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import * as features from '../../../release-loop/feature-store.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL = 'FU-MAIN-9633B27788AA9397C413';
const SCENE = 'GOAL-FU-MAIN-9633B27788AA9397C413-PROOF';
const PR = 51211;
const HEAD = 'bf0d7f7e54bbcf8ec6e5dc85f78652f2ebf128a2';
const FEATURE_FILE = 'src/release-loop/feature-store.ts';
const at = '2026-12-23T12:00:00.000Z';

function fixture(version: string, root: string) {
  const folder = join(root, 'release', version);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'checklist.json'), JSON.stringify({
    version,
    released: '0.2.6',
    dev: '0.2.10-dev.1',
    items: [{
      id: 'L13e', title: 'Feature-store ordering', status: 'yellow', disposition: 'move', evidence: '#51211',
      updatedAt: '2026-10-01T00:00:00.000Z', updatedBy: 'OP',
    }],
    history: [{ at: '2026-10-01T00:00:00.000Z', by: 'OP', id: 'L13e', field: 'add', from: null, to: 'original', released: '0.2.6', dev: '0.2.10-dev.1' }],
  }));
}

function proveFeatureStore(root: string) {
  setElanousConfigDir(root);
  try {
    assert.equal(getElanousConfigDirOverrideSource(), 'programmatic');
    // Create the newer directory first: the disabling mutation then exposes an unsorted filesystem read.
    fixture('0.2.10', root);
    fixture('0.2.9', root);

    // history() is the real read entry point. The literal order is the landed #51211 fix:
    // legacy versions are ordered numerically, not by directory-name lexicography.
    const versions = features.history('L13e').map(entry => entry.version);
    assert.deepEqual(versions, ['0.2.9', '0.2.10'], 'legacy history must import 0.2.9 before 0.2.10');

    // The real move entry point carries the writer boundary and the existing cell's evidence.
    features.remove('0.2.10', 'L13e', 'OP', '', '');
    const count = features.history('L13e').length;
    features.move('L13e', '0.2.9', '0.2.10', 'OP', '', '');
    const moved = features.list('0.2.10').items.find(item => item.id === 'L13e');
    assert.deepEqual(
      moved && { title: moved.title, status: moved.status, evidence: moved.evidence, disposition: moved.disposition },
      { title: 'Feature-store ordering', status: 'yellow', evidence: '#51211', disposition: 'move' },
      're-placement must retain the cell state and evidence',
    );
    assert.deepEqual(features.history('L13e').slice(count).map(row => ({ field: row.field, from: row.from, to: row.to, reason: row.reason })), [
      { field: 'move', from: '0.2.9', to: '0.2.10', reason: undefined },
      { field: 'writer', from: null, to: null, reason: 'carry writer from 0.2.9' },
    ]);
    return { versions, moved: true, writer: 'carry writer from 0.2.9' };
  } finally {
    resetElanousConfigDir();
  }
}

async function proveRecoveryHarvest(root: string) {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const report = { id: '89613313C74E67A81DC7-61', kind: 'test', ref: 'src/release-loop/feature-store.test.ts > landed feature-store ordering', line: 'test failure', by: 'pregate:sim', evidence: 'main reproduction is green at bf0d7f7e54bbcf8ec6e5dc85f78652f2ebf128a2', status: 'routed', cell: CELL, goalId: CELL, count: 1, submitted: Date.parse(at) };
  writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  const goal: GoalRow = {
    id: CELL, version: '0.4.33', kind: 'implement', world: 'supervisors', priority: 'P0',
    title: 'Feature-store ordering recovery',
    done: 'Prove FU-MAIN-9633B27788AA9397C413 with synthetic events at the real entry point in src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-9633B27788AA9397C413-PROOF.ts',
    route: 'goal', external: true, why: 'pinned recovery after first capsule failed', status: 'placed', host: 'first', batch: 'first',
    goal: 'Reproduce first. If already green, close with test evidence without opening a PR.', contract: simCellContract(CELL), attempts: 0, at,
    triedHosts: ['first'], files: [FEATURE_FILE],
  };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [CELL]: goal }, batches: { first: { id: 'first', host: 'first', at, state: 'placed', goals: [CELL], executionPath: 'capsule' } }, pregates: {} }));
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
      ? { id: CELL, state: 'failed', summary: 'first capsule failed — terminal aborted' }
      : { id: CELL, state: 'done', summary: `CHILD_RESULT ${CELL} pr=${PR} head=${HEAD.slice(0, 12)}` }] }),
    prView: p => p === PR ? { state: 'OPEN', isDraft: false, head: HEAD } : null,
  };
  const d = { dir, now: new Date(at), policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodeHarvest(d);
  nodeAutopsy(d);
  assert.equal(readLedger(d).goals[CELL]?.status, 'verified');
  assert.equal(readLedger(d).goals[CELL]?.cls, 'aborted');
  assert.equal(readLedger(d).goals[CELL]?.attempts, 1);
  await nodeWrite(d);
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  assert.equal(readLedger(d).goals[CELL]?.host, 'second');
  assert.deepEqual(sent.map(goal => goal.files), [[FEATURE_FILE]]);
  assert.deepEqual(nodeHarvest(d).queued, [PR]);
  assert.equal(readLedger(d).goals[CELL]?.pr, PR);
  assert.equal(readLedger(d).goals[CELL]?.status, 'done');
  return { placed: 'second', pinned: true, queued: [PR], pr: PR, featureFile: FEATURE_FILE };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE,
  title: 'Feature-store ordering survives recovery and open-PR harvest',
  async run(ctx) {
    try {
      const feature = proveFeatureStore(ctx.universeRoot);
      ctx.recorder.event('feature-store.real-entry-point', feature);
      const recovery = await proveRecoveryHarvest(ctx.universeRoot);
      ctx.recorder.event('fleet-conductor.pinned-replacement-open-pr', recovery);
      const facts = { feature, recovery, reviewedCommit: HEAD, changedFile: FEATURE_FILE };
      assert.deepEqual(facts, {
        feature: { versions: ['0.2.9', '0.2.10'], moved: true, writer: 'carry writer from 0.2.9' },
        recovery: { placed: 'second', pinned: true, queued: [PR], pr: PR, featureFile: FEATURE_FILE },
        reviewedCommit: HEAD,
        changedFile: FEATURE_FILE,
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`${error instanceof Error ? error.message : String(error)}`, `${SCENE} literal expectation failed`);
    }
  },
}];
