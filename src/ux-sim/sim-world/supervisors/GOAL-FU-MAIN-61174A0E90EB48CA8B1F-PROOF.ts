import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PrManager, UpsertPrInput } from '../../../autopilot/pr-manager.js';
import { runPrLand, type PrLandDeps } from '../../../cli/pr-cli.js';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import type { FederatedUnfinishedRunLedgerEntry } from '../../../self-implement/run-ledger.js';
import type { RunningRunsResult } from '../../../self-implement/running-runs.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-61174A0E90EB48CA8B1F';
const incident = '9D985BFE3DF201BE65B3-497';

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

function emptyRunningRuns(): RunningRunsResult {
  const counts: RunningRunsResult['counts'] = { running: 0, 'probable-running': 0, 'ended-unclosed': 0, unknown: 0 };
  const observation = { runsNotYetInLedgerDuringAuthoringAreNotCounted: true, includesTest: true } as const;
  const countedStatuses = ['running', 'probable-running'] as const;
  // #52918 introduced this fixture after the running-runs contracts in af9f67ead4 and 1155cc630f.
  return {
    entries: [],
    counts,
    total: 0,
    countedStatuses,
    observation,
    quantities: {
      counts: { value: counts, population: 'all assessed runs', observation },
      total: { value: 0, population: 'all assessed runs', observation },
      entries: { value: 0, population: 'all assessed runs', observation },
      running: { value: 0, population: 'assessed runs whose status is in countedStatuses', observation },
    },
    ledger: {
      ledgerDirectories: [],
      unreadableLedgerDirectoryCount: 0,
      missingLedgerDirectoryCount: 0,
      unreadableLedgerDirectoryAccessCount: 0,
      indeterminateLedgerDirectoryCount: 0,
      unreadableLedgerCount: 0,
    },
    pty: {
      unreadable: [],
      observedRefCount: 0,
      withoutRunIdCount: 0,
      notCountedRefCount: 0,
    },
  };
}

function unfinishedRun(runId: string, plannedPaths: readonly string[], goalDocumentPath: string | null = null): FederatedUnfinishedRunLedgerEntry {
  return {
    runId,
    plannedPaths,
    branch: 'se/test',
    status: 'terminal-status-missing',
    plannedPathStatus: 'found-ledger-goal-file',
    declaredPaths: [],
    declaredPathStatus: 'no-declared-paths',
    pathMatchReasons: {},
    goalDocumentPath,
    goalDocumentSearchDirectory: null,
    lastActivityTimestamp: null,
    lastActivityAgeMs: null,
    lastActivityStatus: 'timestamp-missing',
    lifecycle: 'live',
    ledgerDirectory: '/tmp/run-ledger',
  };
}

function makeLandRun(paths: readonly string[]) {
  const stagedStatus = paths.map((p) => `M  ${p}`).join('\0') + '\0';
  const numstatArgs = 'diff --cached --numstat --no-renames -z';
  return (cmd: string, args: readonly string[]) => {
    const joined = args.join(' ');
    if (cmd === 'git' && args[0] === 'status') return { ok: true, out: stagedStatus };
    if (cmd === 'git' && args[0] === 'diff' && args.includes('--name-only')) return { ok: true, out: paths.join('\n') };
    if (cmd === 'git' && joined === 'remote') return { ok: true, out: 'origin\n' };
    if (cmd === 'git' && joined === 'config --get remote.origin.url') return { ok: true, out: 'git@github.com:example/repo.git\n' };
    if (cmd === 'git' && joined === 'rev-parse --verify --quiet refs/remotes/origin/main') return { ok: true, out: 'remote-sha\n' };
    if (cmd === 'git' && joined === numstatArgs) return { ok: true, out: '' };
    if (cmd === 'gh' && joined.includes('pr view')) return { ok: true, out: 'main' };
    return { ok: false, out: '' };
  };
}

// C1: runPrLand with --exclude-active-run-files passes scope-revert-guard when git diff --name-only is stubbed,
// aborts with exit 1 when excluding a non-goal source file (naming the file and --exclude-active-run-sources),
// proceeds when --exclude-active-run-sources is given, and does not block when only a goal document is excluded (#49973).
async function verifyExcludeActiveRunFilesGuard(root: string) {
  const freezeRoot = join(root, 'freeze-root');
  mkdirSync(freezeRoot, { recursive: true });

  const baseDeps: Omit<PrLandDeps, 'manager' | 'run' | 'out' | 'listUnfinishedRuns'> = {
    prodFreezeRoot: freezeRoot,
    hostName: () => 'msb1',
    currentBranch: () => 'feat/land',
    resolveBase: () => 'origin/main',
    queryRunningRuns: () => emptyRunningRuns(),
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

  // 1. Non-goal source excluded without --exclude-active-run-sources -> abort with exit 1, no upsert/merge
  const sourceFile = 'src/self-implement/gate-baseline.ts';
  const blocked = fakeManager();
  const blockedLogs: string[] = [];
  const blockedErrors: string[] = [];
  const blockedCode = await runPrLand({ excludeActiveRunFiles: true }, {
    ...baseDeps,
    manager: blocked.manager,
    out: { log: (m) => blockedLogs.push(m), error: (m) => blockedErrors.push(m) },
    run: makeLandRun([sourceFile]),
    listUnfinishedRuns: () => [unfinishedRun('run-abc', [sourceFile])],
  });
  assert.equal(blockedCode, 1);
  assert.equal(blocked.calls.includes('upsert'), false);
  assert.equal(blocked.calls.includes('merge'), false);
  const stopLine = blockedErrors.find((line) => line.includes('✗ active-run-files'));
  assert.ok(stopLine, 'expected ✗ active-run-files error line');
  assert.equal(stopLine.includes(sourceFile), true);
  assert.equal(stopLine.includes('--exclude-active-run-sources'), true);

  // 2. --exclude-active-run-sources overrides the block
  const forced = fakeManager();
  const forcedLogs: string[] = [];
  const forcedErrors: string[] = [];
  const forcedCode = await runPrLand({ excludeActiveRunFiles: true, excludeActiveRunSources: true }, {
    ...baseDeps,
    manager: forced.manager,
    out: { log: (m) => forcedLogs.push(m), error: (m) => forcedErrors.push(m) },
    run: makeLandRun([sourceFile]),
    listUnfinishedRuns: () => [unfinishedRun('run-abc', [sourceFile])],
  });
  assert.equal(forcedCode, 0);
  assert.equal(forced.calls.includes('upsert'), true);

  // 3. Goal document only -> allowed without --exclude-active-run-sources
  const goalDoc = 'docs/goals/GOAL-src-cli-pr-cli-ts-2026-08-27.md';
  const goalOnly = fakeManager();
  const goalLogs: string[] = [];
  const goalErrors: string[] = [];
  const goalCode = await runPrLand({ excludeActiveRunFiles: true }, {
    ...baseDeps,
    manager: goalOnly.manager,
    out: { log: (m) => goalLogs.push(m), error: (m) => goalErrors.push(m) },
    run: makeLandRun([goalDoc]),
    listUnfinishedRuns: () => [unfinishedRun('run-abc', [], goalDoc)],
  });
  assert.equal(goalCode, 0);
  assert.equal(goalOnly.calls.includes('upsert'), true);
  assert.equal(goalErrors.some((line) => line.includes('✗ active-run-files')), false);

  return { blockedCode, forcedCode, goalCode };
}

// E1 + U1: FU-MAIN-61174A0E90EB48CA8B1F is placed again after its first capsule failed,
// and the fleet conductor harvests FU-MAIN-61174A0E90EB48CA8B1F with PR #49973 open.
async function verifyConductorRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T10:15:00Z');
  const head = '3567da93aeafa1b2c3d4e5f6a1b2c3d4e5f6a1b2';
  const pr = 49973;
  const report = {
    id: incident,
    kind: 'test',
    ref: 'test/cli/pr-cli.test.ts',
    line: 'test failure',
    by: 'pregate',
    evidence: 'RED on main without diff --name-only stub in exclusion fixture',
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
  id: 'GOAL-FU-MAIN-61174A0E90EB48CA8B1F-PROOF',
  title: 'runPrLand enforces --exclude-active-run-files guard under scope-revert-guard and FU-MAIN-61174A0E90EB48CA8B1F re-places and harvests with PR #49973 open',
  async run(ctx) {
    const c1 = await verifyExcludeActiveRunFilesGuard(ctx.universeRoot);
    const conductor = await verifyConductorRecovery(ctx.universeRoot);
    ctx.recorder.event('recovery.test-failure', { ...c1, ...conductor });
    return { ok: true };
  },
}];
