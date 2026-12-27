import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { codexBackend, runAgentMission } from '../../../agent-mission/driver.js';
import type { LiveCodexHomePorts } from '../../../agent-mission/codex-cli-home.js';
import type { PtyHandle } from '../../../pty-shell/registry.js';
import { decideInterventionStep } from '../../../self-implement/intervention-step.js';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-FB497EC22C17A015326F';
const incident = '6F14DA67E8B4CFBA4A28-2170';

// C1: runAgentMission forwards deps.codexHomePorts through resolveBackendSpawn into applyCodexCliHome
// so isolated Codex mission tests do not depend on host account policy (#52626).
async function verifyCodexHomePortsForwarded(root: string): Promise<{ spawnedCodexHome: string | undefined; accountsCalls: number }> {
  const workDir = join(root, 'mission-worktree');
  const simCodexHome = join(root, 'sim-codex-home');
  mkdirSync(workDir, { recursive: true });
  mkdirSync(simCodexHome, { recursive: true });
  writeFileSync(join(simCodexHome, 'auth.json'), '{}');

  const prevCodexHome = process.env.CODEX_HOME;
  const prevCodexAccount = process.env.ELANOUS_CODEX_ACCOUNT;
  delete process.env.CODEX_HOME;
  delete process.env.ELANOUS_CODEX_ACCOUNT;

  let spawnedCodexHome: string | undefined;
  let accountsCalls = 0;
  const codexHomePorts: LiveCodexHomePorts = {
    accounts: () => {
      accountsCalls += 1;
      return [{ account: 'sim-codex', homes: [simCodexHome], credits: false }];
    },
    pace: () => ({ 'openai-codex:sim-codex': { pace: 0.1 } }),
    hasLogin: (home) => home === simCodexHome,
    home: () => root,
  };

  try {
    const result = await runAgentMission(
      {
        mission: 'Verify isolated codexHomePorts forwarding',
        repo: workDir,
        branch: 'fixture',
        agent: codexBackend,
        evidence: { kind: 'doc', dirRel: 'docs', glob: /fixture/ },
        memory: false,
        enhance: false,
        resources: 'off',
        commit: false,
        screensDir: join(root, 'screens'),
      },
      {
        codexHomePorts,
        createWorktree: (() => ({ path: workDir, branch: 'fixture', base: 'HEAD' })) as never,
        recordWorktreeProvenance: () => {},
        startPty: ((opts) => {
          spawnedCodexHome = opts.env?.CODEX_HOME;
          return {
            id: opts.id!,
            kind: opts.kind!,
            nickname: 'fixture',
            accessMode: 'auto',
            isAlive: () => true,
            canWrite: () => true,
            drainDelta: () => '',
            renderScreen: async () => 'ready',
            renderScreenPng: async () => null,
            write: () => {},
            kill: () => {},
          } as unknown as PtyHandle;
        }),
        runControlLoop: async () => ({ termination: { kind: 'success' }, steps: 1 }) as never,
        checkEvidence: () => ({ ok: true, path: workDir }),
      },
    );
    assert.equal(result.ok, true);
    assert.equal(accountsCalls > 0, true, 'expected codexHomePorts.accounts() to be consulted');
    assert.equal(spawnedCodexHome, simCodexHome, 'expected spawned CODEX_HOME to come from deps.codexHomePorts');
    return { spawnedCodexHome, accountsCalls };
  } finally {
    if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevCodexHome;
    if (prevCodexAccount === undefined) delete process.env.ELANOUS_CODEX_ACCOUNT;
    else process.env.ELANOUS_CODEX_ACCOUNT = prevCodexAccount;
  }
}

// C1: enter through runAgentMission with a synthetic HTTPS GitHub origin. The branch is
// pushed only to a local bare repository; the injected PR runner is the sole synthetic failure.
async function verifyGitHubHttpsPrFailure(attemptRoot: string, expectedFailure: string) {
  const repo = join(attemptRoot, 'repo');
  const bare = join(attemptRoot, 'remote.git');
  const events: string[] = [];
  let prCalls = 0;
  let pushedHead: string | undefined;
  const previousDebugLog = debug.log;
  debug.log = (() => {}) as typeof debug.log;
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

  try {
    mkdirSync(attemptRoot, { recursive: true });
    git(attemptRoot, 'init', '-q', '--bare', bare);
    git(attemptRoot, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.email', 'sim@example.test');
    git(repo, 'config', 'user.name', 'SimKit');
    mkdirSync(join(repo, 'docs'), { recursive: true });
    writeFileSync(join(repo, 'docs', 'fixture.md'), 'synthetic evidence');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'seed');
    git(repo, 'checkout', '-qb', 'fixture');
    git(repo, 'remote', 'add', 'origin', 'https://github.com/x/y.git');
    assert.equal(git(repo, 'remote', 'get-url', '--push', 'origin'), 'https://github.com/x/y.git');

    const observation = {
      screen: 'synthetic agent screen',
      state: 'idle' as const,
      step: 0,
      intervention: decideInterventionStep({
        screen: 'synthetic agent screen', previous: null, stopAfterSameScreens: 2,
        descriptor: { level: 'L3', controlStance: 'owned', draft: 'continue' },
      }),
      changed: false,
    };
    const run = runAgentMission({
      mission: 'Synthetic GitHub HTTPS PR failure proof', repo, branch: 'fixture', base: 'main',
      agent: codexBackend, evidence: { kind: 'doc', dirRel: 'docs', glob: /fixture/ },
      memory: false, resources: 'off', commit: true, screensDir: join(repo, 'screens'),
    }, {
      codexHomePorts: {
        accounts: () => [], pace: () => ({}), hasLogin: () => false, home: () => attemptRoot,
      } satisfies LiveCodexHomePorts,
      createWorktree: (() => ({ path: repo, branch: 'fixture', base: 'main' })) as never,
      recordWorktreeProvenance: () => {},
      emitContextEvent: () => {},
      startPty: (opts) => ({
        id: opts.id!, kind: opts.kind!, nickname: 'simulated mission', accessMode: 'auto',
        isAlive: () => true, canWrite: () => true, drainDelta: () => '',
        renderScreen: async () => 'done', renderScreenPng: async () => null,
        write: () => {}, kill: () => {},
      } as unknown as PtyHandle),
      checkEvidence: () => { events.push('evidence'); return { ok: true, path: repo }; },
      commitWorktree: (cwd, message) => {
        assert.equal(existsSync(join(cwd, '.mission-prompt.md')), false);
        git(cwd, 'add', '-A');
        git(cwd, 'commit', '-qm', message);
        events.push('commit');
        return { ok: true, out: 'synthetic local commit' };
      },
      pushWorktree: (cwd, branch) => {
        git(bare, 'fetch', cwd, `HEAD:refs/heads/${branch}`);
        pushedHead = git(bare, 'rev-parse', `refs/heads/${branch}`);
        events.push('push');
      },
      dispatchOpenPullRequest: () => {
        prCalls += 1;
        assert.equal(events.includes('push'), true, 'PR runner must be reached after the synthetic push');
        assert.equal(pushedHead, git(repo, 'rev-parse', 'HEAD'), 'the synthetic destination must have the pushed branch');
        events.push('pr');
        throw new Error('synthetic GitHub HTTPS PR failure');
      },
      runControlLoop: async (_brain, controlDeps) => {
        writeFileSync(join(repo, 'output.txt'), 'synthetic mission output');
        try {
          await controlDeps.handoff!({ action: 'handoff', to: 'elanous', mission: 'Run synthetic PR gate' }, observation);
        } catch (error) {
          return { termination: { kind: 'error', message: String(error) }, steps: 1 } as never;
        }
        return { termination: { kind: 'success' }, steps: 1 } as never;
      },
    });

    await assert.rejects(run, (error: unknown) => {
      assert(error instanceof Error);
      assert.equal(error.message, expectedFailure);
      return true;
    });
    assert.equal(prCalls, 1, 'the shipped GitHub HTTPS path must invoke the PR runner exactly once');
    assert.equal(pushedHead, git(repo, 'rev-parse', 'HEAD'), 'the PR failure must occur after the branch was pushed');
    assert.deepEqual(events, ['evidence', 'commit', 'push', 'pr']);
    return { prCalls, pushedHead, error: expectedFailure, events };
  } finally {
    debug.log = previousDebugLog;
    rmSync(attemptRoot, { recursive: true, force: true });
  }
}

// E1: deliberately fail the added literal outcome assertion, prove the attempt is cleaned,
// then run the same real path again in this process and require it to pass.
async function verifyPrFailureCleanupAndRetry(root: string) {
  const failedAttempt = join(root, 'github-https-pr-check-throws');
  let checkThrew = false;
  try {
    await verifyGitHubHttpsPrFailure(failedAttempt, 'deliberately incorrect expected failure');
  } catch (error) {
    checkThrew = error instanceof Error && error.name === 'AssertionError';
  }
  assert.equal(checkThrew, true, 'the mismatched added outcome check must throw an assertion');
  assert.equal(existsSync(failedAttempt), false, 'finally must remove the failed attempt and its local remote');

  const retry = await verifyGitHubHttpsPrFailure(join(root, 'github-https-pr-check-retry'), 'synthetic GitHub HTTPS PR failure');
  assert.equal(retry.error, 'synthetic GitHub HTTPS PR failure');
  assert.deepEqual(retry.events, ['evidence', 'commit', 'push', 'pr']);
  return { checkThrew, resourcesRestored: !existsSync(failedAttempt), retryGreen: retry.prCalls === 1 };
}

// E1 + U1: FU-MAIN-FB497EC22C17A015326F is placed again after its first capsule failed,
// and the fleet conductor harvests FU-MAIN-FB497EC22C17A015326F with PR #52626 open.
async function verifyConductorRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T10:15:00Z');
  const head = 'd76bfc24a567e3c3176ae7c4028405c13d32f09c';
  const pr = 52626;
  const report = {
    id: incident,
    kind: 'test',
    ref: 'src/agent-mission/driver.test.ts',
    line: 'test failure',
    by: 'pregate',
    evidence: 'RED on host without codexHomePorts seam',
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
    goal: 'Task: Reproduce the driver test failure and repair it.\nFailure inbox row: ' + brief,
    contract: simCellContract(id),
    attempts: 0,
    at: now.toISOString(),
    triedHosts: ['first'],
    files: ['src/agent-mission/backends.ts', 'src/agent-mission/driver.ts', 'src/agent-mission/driver.test.ts'],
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
    failureFacts: () => new Map([[id, report]]),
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
  assert.deepEqual(sent.map(g => g.files), [['src/agent-mission/backends.ts', 'src/agent-mission/driver.ts', 'src/agent-mission/driver.test.ts']]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  assert.match(sent[0]!.goal, /"line":"test failure","ref":"src\/agent-mission\/driver\.test\.ts"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-FB497EC22C17A015326F-PROOF',
  title: 'runAgentMission preserves the GitHub HTTPS PR failure after push and restores a failed scene check',
  async run(ctx) {
    const c1 = await verifyCodexHomePortsForwarded(ctx.universeRoot);
    const prFailure = await verifyPrFailureCleanupAndRetry(ctx.universeRoot);
    assert.equal(prFailure.retryGreen, true, 'C1: the shipped path must remain a failure after its synthetic push');
    assert.equal(prFailure.resourcesRestored, true, 'E1: failed assertion state and local resources must be restored');
    assert.equal(prFailure.checkThrew, true, 'E1: the first added literal outcome check must throw');
    const conductor = await verifyConductorRecovery(ctx.universeRoot);
    ctx.recorder.event('github-https-pr-failure-after-push', { ...prFailure });
    ctx.recorder.event('recovery.test-failure', { ...c1, ...conductor });
    return { ok: true };
  },
}];
