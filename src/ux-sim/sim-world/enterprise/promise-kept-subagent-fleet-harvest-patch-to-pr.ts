// PROMISE-KEPT-SUBAGENT-FLEET-HARVEST-PATCH-TO-PR — Snapshot-backed L2a and L2b subagent commits share the harvest envelope including PR refusal
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { openWorkspaceStore } from '../../../worker/capsule-workspace-store.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios as existingCellScenarios } from './subagent-fleet-harvest-patch-to-pr.js';

interface L2OutcomeRow {
  readonly kind: string;
  readonly id: string;
  readonly goalId: string;
  readonly level: string;
  readonly outcome: string;
  readonly commit: string | null;
  readonly branch: string | null;
  readonly diskKb: number;
  readonly upperBytes: number;
  readonly patchBytes: number;
}

function setupRepo(root: string) {
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  const git = (cwd: string, args: readonly string[]) => execFileSync('git', [
    '-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args,
  ], { encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(repo, ['init', '-q', '-b', 'main']);
  writeFileSync(join(repo, 'shared.txt'), 'base\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);
  const remote = join(root, 'remote.git');
  git(repo, ['init', '-q', '--bare', remote]);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-qu', 'origin', 'main']);
  const originalBase = git(repo, ['rev-parse', 'HEAD']);
  const snapshot = join(root, 'snapshot');
  mkdirSync(snapshot, { recursive: true });
  writeFileSync(join(snapshot, 'shared.txt'), 'base\n');
  return { repo, git, originalBase, snapshot };
}

async function runHarvestedBatch(
  root: string,
  kind: 'subagent' | 'child-harness',
  level: 'L2a' | 'L2b',
  mode: 'commit' | 'no-commit' | 'pr-refused',
) {
  const envKeys = [
    'ELANOUS_LLM_MODE',
    'ELANOUS_TEST_FAKE_LLM_TOOL_CALL',
    'ELANOUS_TEST_FAKE_LLM_RESPONSE',
    'ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES',
    'ELANOUS_TEST_FAKE_LLM_SCRIPT',
    'ELANOUS_UNIVERSE_HEAD_SHA',
  ] as const;
  const saved = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
  process.env.ELANOUS_LLM_MODE = 'fake';
  if (mode === 'no-commit') {
    delete process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL;
    process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = 'No edits required.';
  } else {
    process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = JSON.stringify({ when: 'Update', name: 'Write', args: {} });
    process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = 'The requested change is complete and ready for handoff.';
  }
  delete process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES;
  delete process.env.ELANOUS_TEST_FAKE_LLM_SCRIPT;
  delete process.env.ELANOUS_UNIVERSE_HEAD_SHA;

  const stateRoot = join(root, 'state');
  const previous = getTestStateRoot();
  setTestStateRoot(stateRoot);
  const store = new WorkerRegistryStore(':memory:');
  const registry = new AgentRegistry();
  const { repo, git, originalBase, snapshot } = setupRepo(root);
  const requests: Array<{ head: string; branch: string; base: string; title: string; body: string; isDraft: boolean }> = [];
  let released = false;

  const host: ChildHarnessHost = {
    git: (cwd, args) => git(cwd, args),
    start() { throw new Error('In-process capsule must not start a child harness'); },
    rssBytes: () => null,
    openDraftPr(cwd, pr) {
      if (mode === 'pr-refused') throw new Error('Synthetic PR door refusal');
      const head = level === 'L2a' ? pr.head : 'HEAD';
      requests.push({
        head: git(cwd, ['rev-parse', head]),
        branch: pr.head,
        base: pr.base,
        title: pr.title,
        body: pr.body,
        isDraft: pr.draft === true,
      });
      return `https://github.com/sim/repo/pull/${requests.length}`;
    },
    prExists: () => true,
  };

  try {
    const workdir = resolveElanWorkdirContract({
      ...currentElanWorkdirFacts({ run: `${kind}-${level}-${mode}`, repo }),
      universe: 'sim',
      stateRoot,
      configDir: join(root, 'config'),
      prodRoot: join(root, 'prod'),
      stateDirSource: 'sim',
    }, loadElanWorkdirPolicy());

    const driver = kind === 'subagent'
      ? createSubagentCapsuleFleetDriver(
        registry,
        body => ({
          definition: { name: 'capsule-proof', tools: ['Write'], systemPrompt: 'Perform the requested edit.', omitInheritedContext: true },
          provider: testFakeLlmProvider,
          tools: [{ name: 'Write', description: 'Write the requested file', parameters: { type: 'object', properties: {} } }],
          dispatchTool: async () => {
            if (mode === 'no-commit') return 'no-op';
            if (body.overlay) {
              const { buildCliAgentTools } = await import('../../../cli/agent-cli.js');
              return buildCliAgentTools(undefined, undefined, body.cwd, undefined, body.overlay).dispatch('Write', {
                file_path: 'shared.txt',
                content: 'updated-by-l2a\n',
              });
            }
            writeFileSync(join(body.cwd, 'shared.txt'), 'updated-by-l2b\n');
            return 'written';
          },
        }),
        host,
        { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null },
        level === 'L2a' ? { acquireSnapshot: async () => ({ root: snapshot, release() { released = true; } }) } : {},
      )
      : createChildHarnessFleetDriver(host, {
        rulesGatePolicy: null,
        afterDone: null,
        shipToHqPolicy: null,
        spotCheckpointPolicy: null,
        runBody: async body => {
          if (mode !== 'no-commit') {
            writeFileSync(join(body.cwd, 'shared.txt'), 'updated-by-child\n');
          }
          return { state: 'done', turns: 1, sessionId: null, reply: 'The requested change is complete.', reason: 'synthetic child' };
        },
      });

    const fleet = createWorkerFleet({ store, drivers: [driver] });
    const goalId = `goal-${kind}-${level}-${mode}`;
    const batch = await runFleetBatch({
      goals: [{ id: goalId, goal: 'Update shared.txt', files: ['shared.txt'] }],
      kind,
      params: { repo, workdir, isolationTags: ['verb:make'], ...(kind === 'subagent' ? { isolationLevel: level } : {}) },
      owner: 'sim',
      fleet,
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false },
      sleep: () => Bun.sleep(1),
    });

    const conductorDir = join(root, 'conductor');
    mkdirSync(conductorDir, { recursive: true });
    const at = '2026-12-21T10:00:00.000Z';
    const g: GoalRow = {
      id: goalId,
      version: '0.4.28',
      priority: 'P1',
      title: 'Synthetic edit',
      kind: 'implement',
      world: 'enterprise',
      done: 'Open a PR',
      route: 'goal',
      why: 'synthetic',
      at,
      status: 'placed',
      batch: 'batch',
      attempts: 0,
      triedHosts: [],
    };
    const ledger: Ledger = {
      goals: { [goalId]: g },
      pregates: {},
      batches: {
        batch: {
          id: 'batch',
          host: 'synthetic-worker',
          goals: [goalId],
          at,
          state: 'placed',
          account: null,
          executionPath: kind === 'subagent' ? 'subagent' : 'capsule',
          hostClass: 'local',
          goalKinds: { [goalId]: 'implement' },
        },
      },
    };
    const ports = {
      hosts: () => ['synthetic-worker'],
      prView: (number: number) => requests[number - 1] ? { state: 'OPEN', ...requests[number - 1] } : null,
      crossStatus: () => new Map(),
      preemptible: () => false,
      readBatch: () => JSON.stringify({
        ...batch,
        envelopes: batch.envelopes.map(e => (e.state === 'done' && requests.length === 1
          ? { ...e, summary: `${e.summary}\nCHILD_RESULT ${e.id} pr=1 head=${requests[0]!.head}` }
          : e)),
      }),
    } as unknown as ConductorPorts;
    const deps: ConductorDeps = {
      dir: conductorDir,
      now: new Date('2026-12-21T10:12:00.000Z'),
      ports,
      policy: loadFleetConductorPolicy(),
      runId: `${kind}-${level}-${mode}`,
    };
    writeFileSync(ledgerPath(deps), JSON.stringify(ledger));
    await nodeHarvest(deps);
    const harvested = readLedger(deps);

    const outcomesPath = join(stateRoot, 'capsule-workspace-outcomes.jsonl');
    const l2Outcomes = existsSync(outcomesPath)
      ? readFileSync(outcomesPath, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as L2OutcomeRow)
      : [];
    const overlayDirs = existsSync(join(stateRoot, 'capsule-overlays'))
      ? readdirSync(join(stateRoot, 'capsule-overlays'))
      : [];
    const patchPath = overlayDirs[0] ? join(stateRoot, 'capsule-overlays', overlayDirs[0], 'patch.diff') : null;
    const patchContent = patchPath && existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : null;
    const wsRows = openWorkspaceStore(stateRoot).port.rows();

    return {
      goalId,
      originalBase,
      batch,
      envelope: batch.envelopes[0]!,
      outcome: harvested.batches.batch?.outcomes?.[0],
      goalRow: harvested.goals[goalId],
      requests,
      released,
      l2Outcomes,
      patchContent,
      wsRows,
    };
  } finally {
    store.close();
    setTestStateRoot(previous ?? null);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-SUBAGENT-FLEET-HARVEST-PATCH-TO-PR',
    title: 'Snapshot-backed L2a and L2b subagent commits share the harvest envelope including PR refusal',
    async run(ctx: SimWorldScenarioContext) {
      // E1: Everything that enterprise/SUBAGENT-FLEET-HARVEST-PATCH-TO-PR checks today still holds.
      const existing = existingCellScenarios[0]!;
      const existingResult = await existing.run({ ...ctx, scenarioId: existing.id, universeRoot: join(ctx.universeRoot, 'existing') });
      ctx.recorder.event('promise.existing-cell', existingResult);
      if (!existingResult.ok) return existingResult;

      // C1: L2a (snapshot-backed), L2b, and child-harness commits produce identical harvest outcome rows.
      const l2aPr = await runHarvestedBatch(join(ctx.universeRoot, 'l2a-pr'), 'subagent', 'L2a', 'commit');
      const l2bPr = await runHarvestedBatch(join(ctx.universeRoot, 'l2b-pr'), 'subagent', 'L2b', 'commit');
      const childPr = await runHarvestedBatch(join(ctx.universeRoot, 'child-pr'), 'child-harness', 'L2b', 'commit');

      const normalize = (o: typeof l2aPr.outcome) => o ? {
        class: o.class,
        body: 'child-harness',
        failureClass: o.failureClass ?? null,
      } : null;

      const parityOk = !!l2aPr.outcome && !!l2bPr.outcome && !!childPr.outcome
        && l2aPr.outcome.class === 'pr'
        && l2aPr.outcome.body === 'subagent'
        && l2bPr.outcome.class === 'pr'
        && l2bPr.outcome.body === 'subagent'
        && l2aPr.goalRow?.pr === 1
        && l2bPr.goalRow?.pr === 1
        && childPr.goalRow?.pr === 1
        && JSON.stringify(normalize(l2aPr.outcome)) === JSON.stringify(normalize(childPr.outcome))
        && JSON.stringify(normalize(l2bPr.outcome)) === JSON.stringify(normalize(childPr.outcome));

      ctx.recorder.event('promise.commit-parity', {
        parityOk,
        l2a: l2aPr.outcome,
        l2b: l2bPr.outcome,
        child: childPr.outcome,
      });

      if (!parityOk) {
        return simWorldFailure(
          'C1 L2a/L2b/child-harness PR outcome parity mismatch',
          JSON.stringify({ l2a: l2aPr.outcome, l2b: l2bPr.outcome, child: childPr.outcome }),
        );
      }

      // E1/C1: No commit produces a no-change outcome row.
      const l2aEmpty = await runHarvestedBatch(join(ctx.universeRoot, 'l2a-empty'), 'subagent', 'L2a', 'no-commit');
      ctx.recorder.event('promise.no-commit', {
        envelope: l2aEmpty.envelope.state,
        outcome: l2aEmpty.outcome,
        l2Outcome: l2aEmpty.l2Outcomes[0],
      });
      if (
        l2aEmpty.envelope.state !== 'done'
        || l2aEmpty.outcome?.class !== 'no-change'
        || l2aEmpty.outcome?.body !== 'subagent'
        || l2aEmpty.requests.length !== 0
        || l2aEmpty.l2Outcomes[0]?.outcome !== 'no-change'
      ) {
        return simWorldFailure(
          'L2a no-commit did not produce no-change outcome',
          JSON.stringify({ envelope: l2aEmpty.envelope, outcome: l2aEmpty.outcome, l2Outcome: l2aEmpty.l2Outcomes[0] }),
        );
      }

      // U1: Snapshot-backed L2a draft PR refusal preserves salvage patch and completes harvest outcome without throwing prematurely.
      const l2aRefused = await runHarvestedBatch(join(ctx.universeRoot, 'l2a-refused'), 'subagent', 'L2a', 'pr-refused');
      const refusedL2Outcome = l2aRefused.l2Outcomes[0];
      ctx.recorder.event('promise.pr-refused', {
        envelopeState: l2aRefused.envelope.state,
        envelopeSummary: l2aRefused.envelope.summary,
        outcome: l2aRefused.outcome,
        l2Outcome: refusedL2Outcome,
        released: l2aRefused.released,
        wsState: l2aRefused.wsRows[0]?.state,
        hasPatch: !!l2aRefused.patchContent,
      });

      if (
        l2aRefused.envelope.state !== 'failed'
        || !l2aRefused.envelope.summary.includes('draft PR failed: Synthetic PR door refusal')
        || !refusedL2Outcome
        || refusedL2Outcome.level !== 'L2a'
        || refusedL2Outcome.outcome !== 'committed'
        || !/^[a-f0-9]{40}$/.test(refusedL2Outcome.commit ?? '')
        || !refusedL2Outcome.branch?.startsWith('capsule/')
        || !(refusedL2Outcome.patchBytes > 0)
        || !l2aRefused.patchContent?.includes('+updated-by-l2a')
        || !l2aRefused.released
        || l2aRefused.wsRows[0]?.state !== 'harvested'
        || l2aRefused.outcome?.body !== 'subagent'
        || l2aRefused.outcome?.class === 'pr'
        || l2aRefused.outcome?.class === 'no-change'
        || !l2aRefused.outcome?.reason.includes('draft PR failed: Synthetic PR door refusal')
      ) {
        return simWorldFailure(
          'U1 snapshot-backed L2a PR refusal failed to preserve patch or complete harvest outcome',
          JSON.stringify({
            envelope: { state: l2aRefused.envelope.state, summary: l2aRefused.envelope.summary },
            outcome: l2aRefused.outcome,
            l2Outcome: refusedL2Outcome,
            released: l2aRefused.released,
            wsRows: l2aRefused.wsRows,
            hasPatch: !!l2aRefused.patchContent,
          }),
        );
      }

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4 });
      return { ok: true };
    },
  },
];
