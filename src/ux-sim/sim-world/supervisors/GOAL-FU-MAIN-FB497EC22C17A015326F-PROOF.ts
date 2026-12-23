import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { codexBackend, runAgentMission } from '../../../agent-mission/driver.js';
import type { LiveCodexHomePorts } from '../../../agent-mission/codex-cli-home.js';
import type { PtyHandle } from '../../../pty-shell/registry.js';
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
    goal: 'Reproduce first. Failure inbox row: ' + brief,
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
  title: 'runAgentMission forwards codexHomePorts and FU-MAIN-FB497EC22C17A015326F re-places and harvests with PR #52626 open',
  async run(ctx) {
    const c1 = await verifyCodexHomePortsForwarded(ctx.universeRoot);
    const conductor = await verifyConductorRecovery(ctx.universeRoot);
    ctx.recorder.event('recovery.test-failure', { ...c1, ...conductor });
    return { ok: true };
  },
}];
