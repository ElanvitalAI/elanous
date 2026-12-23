import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PrManager, UpsertPrInput } from '../../../autopilot/pr-manager.js';
import { runPrLand, type PrLandDeps } from '../../../cli/pr-cli.js';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { enableLandingFreeze } from '../../../release-loop/landing-freeze.js';
import { assessRunningRuns } from '../../../self-implement/running-runs.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-692C82427AE395754EC2';
const incident = '45B43EB99436625CE5FB-464';

function fakeManager() {
  const calls: string[] = [];
  const upserts: UpsertPrInput[] = [];
  const manager: PrManager = {
    findPrForBranch: () => { calls.push('find-legacy'); return null; },
    findPrForBranchOutcome: () => { calls.push('find'); return { status: 'ok EMPTY', url: null }; },
    upsertPr: (input) => {
      calls.push('upsert');
      upserts.push(input);
      return { ok: true, url: 'https://github.com/example/repo/pull/42', reused: false };
    },
    closePr: () => { calls.push('close'); return true; },
    mergePr: () => { calls.push('merge'); return true; },
    mergePrOutcome: () => { calls.push('merge'); return { ok: true, kind: 'merge-exit-0' }; },
  };
  return { manager, calls, upserts };
}

function makeBaseLookupRun(withDiffStub: boolean) {
  const statusArgs = 'status --porcelain=v1 -z --untracked-files=all';
  const numstatArgs = 'diff --cached --numstat --no-renames -z';
  return (cmd: string, args: readonly string[]) => {
    const joined = args.join(' ');
    if (cmd === 'git' && joined === 'remote') return { ok: true, out: 'origin\n' };
    if (cmd === 'git' && joined === 'config --get remote.origin.url') return { ok: true, out: 'git@github.com:example/repo.git\n' };
    if (cmd === 'git' && joined === 'rev-parse --verify --quiet refs/remotes/origin/main') return { ok: true, out: 'remote-sha\n' };
    if (cmd === 'git' && joined === statusArgs) return { ok: true, out: '' };
    if (cmd === 'git' && joined === numstatArgs) return { ok: true, out: '' };
    if (cmd === 'git' && joined === 'rev-parse HEAD') return { ok: true, out: 'a'.repeat(40) };
    if (withDiffStub && cmd === 'git' && [
      'diff --name-only --no-renames origin/main...HEAD',
      'diff --name-only --no-renames refs/remotes/origin/main...HEAD',
      'diff --name-only HEAD',
    ].includes(joined)) {
      return { ok: true, out: '' };
    }
    if (cmd === 'gh' && joined.includes('pr view')) return { ok: true, out: 'main' };
    return { ok: false, out: '' };
  };
}

// C1: runPrLand with isolated prodFreezeRoot and stubbed git diff --name-only defers a frozen landing,
// queues its head in landing-freeze-pending.json, and a reasoned --force-freeze merges once;
// without diff --name-only succeeding, scope-revert-guard fails closed before touching freeze/upsert.
async function verifyFrozenLandingIsolation(root: string) {
  const state = join(root, 'state');
  const freezeRoot = join(root, 'freeze-root');
  mkdirSync(state, { recursive: true });
  mkdirSync(freezeRoot, { recursive: true });

  const beforeStateDir = process.env.ELANOUS_STATE_DIR;
  const beforeStateSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  const beforeTrack = process.env.ELANOUS_TRACK;

  try {
    process.env.ELANOUS_TRACK = 'OP';
    process.env.ELANOUS_STATE_DIR = state;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    enableLandingFreeze({ reason: 'cut', by: 'OP' }, freezeRoot);

    const baseDeps: Omit<PrLandDeps, 'manager' | 'run' | 'out'> = {
      prodFreezeRoot: freezeRoot,
      hostName: () => 'msb1',
      currentBranch: () => 'feat/land',
      resolveBase: () => 'origin/main',
      listUnfinishedRuns: () => [],
      // #52918's hand-built result drifted from the running-runs contract; assess empty observations.
      queryRunningRuns: () => assessRunningRuns([], { refs: [], unreadable: [] }),
      runTypecheckGate: () => true,
      runIsolationGate: () => true,
      runMockModuleRestoreGate: () => true,
      runModelHardcodeGate: () => true,
      runDaemonPortGate: () => true,
      runPublicLeakGate: () => 0,
      runExportLeakCheck: () => ({ measured: true, hits: [] }),
      runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }),
      runPwaGate: () => true,
      isInteractive: () => false,
    };

    // Fail-closed check when diff --name-only is not stubbed
    const failClosed = fakeManager();
    const failLogs: string[] = [];
    const failErrors: string[] = [];
    const failExit = await runPrLand({}, {
      ...baseDeps,
      manager: failClosed.manager,
      run: makeBaseLookupRun(false),
      out: { log: (m) => failLogs.push(m), error: (m) => failErrors.push(m) },
    });
    assert.equal(failExit, 1, 'runPrLand must fail closed when scope diff cannot be read');
    assert.deepEqual(failClosed.calls, [], 'fail-closed scope-revert-guard must not upsert or merge');
    assert.equal(failErrors.some((line) => line.includes('scope-revert-guard')), true);

    // Isolated frozen landing with diff --name-only stubbed (#50110)
    const { manager, calls } = fakeManager();
    const logs: string[] = [];
    const errors: string[] = [];
    const deps: PrLandDeps = {
      ...baseDeps,
      manager,
      run: makeBaseLookupRun(true),
      out: { log: (m) => logs.push(m), error: (m) => errors.push(m) },
    };

    const deferredExit = await runPrLand({}, deps);
    assert.equal(deferredExit, 0, `expected frozen landing to defer with exit 0, errors=${errors.join('; ')}`);
    assert.deepEqual(calls, ['find', 'upsert']);
    const pending = JSON.parse(readFileSync(join(state, 'landing-freeze-pending.json'), 'utf8')) as Array<{ prNumber: number; headCommit: string }>;
    assert.equal(pending.length, 1);
    assert.equal(pending[0]?.prNumber, 42);
    assert.equal(pending[0]?.headCommit, 'a'.repeat(40));

    const forcedExit = await runPrLand({ forceFreeze: '  version bump  ' }, deps);
    assert.equal(forcedExit, 0);
    assert.deepEqual(calls, ['find', 'upsert', 'find', 'upsert', 'merge']);
    const pendingAfter = JSON.parse(readFileSync(join(state, 'landing-freeze-pending.json'), 'utf8')) as unknown[];
    assert.deepEqual(pendingAfter, []);

    return { failExit, deferredExit, forcedExit, calls: [...calls] };
  } finally {
    if (beforeTrack === undefined) delete process.env.ELANOUS_TRACK;
    else process.env.ELANOUS_TRACK = beforeTrack;
    if (beforeStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = beforeStateDir;
    if (beforeStateSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = beforeStateSource;
  }
}

// E1 + U1: FU-MAIN-692C82427AE395754EC2 is placed again after its first capsule failed,
// and the fleet conductor harvests FU-MAIN-692C82427AE395754EC2 with PR #50110 open.
async function verifyConductorRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T10:15:00Z');
  const head = '2df1752e59e0a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
  const pr = 50110;
  const report = {
    id: incident,
    kind: 'test',
    ref: 'test/cli/pr-cli.test.ts',
    line: 'test failure',
    by: 'pregate',
    evidence: 'RED on main without diff --name-only stub in frozen landing fixture',
    status: 'routed',
    cell: id,
    goalId: id,
    count: 1,
    submitted: 1798020952000,
  };
  writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  const brief = JSON.stringify({ line: report.line, ref: report.ref, evidence: report.evidence, id: report.id, count: report.count });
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
    files: ['test/cli/pr-cli.test.ts'],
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
  assert.deepEqual(sent.map(g => g.files), [['test/cli/pr-cli.test.ts']]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  assert.match(sent[0]!.goal, /"line":"test failure","ref":"test\/cli\/pr-cli\.test\.ts"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-692C82427AE395754EC2-PROOF',
  title: 'runPrLand defers frozen landing with isolated prodFreezeRoot and FU-MAIN-692C82427AE395754EC2 re-places and harvests with PR #50110 open',
  async run(ctx) {
    const c1 = await verifyFrozenLandingIsolation(ctx.universeRoot);
    const conductor = await verifyConductorRecovery(ctx.universeRoot);
    ctx.recorder.event('recovery.test-failure', { ...c1, ...conductor });
    return { ok: true };
  },
}];
