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
      kind,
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

type HarvestBatchRun = Awaited<ReturnType<typeof runHarvestedBatch>>;

function normalizeRunText(text: string, run: HarvestBatchRun): string {
  let out = text.split(run.goalId).join('<goal>');
  if (run.originalBase) out = out.split(run.originalBase).join('<base-sha>');
  const req = run.requests[0];
  if (req?.head) out = out.split(req.head).join('<head-sha>');
  if (req?.branch) out = out.split(req.branch).join('<branch>');
  return out;
}

export function normalizeHarvestOutcomeContract(run: HarvestBatchRun) {
  const o = run.outcome;
  if (!o) return null;
  const req = run.requests[0];
  const expectedBody = run.kind === 'subagent' ? 'subagent' : 'child-harness';
  return {
    goal: o.goal === run.goalId ? '<goal>' : o.goal,
    class: o.class,
    body: o.body,
    bodyMatchesDriver: o.body === expectedBody,
    reportedReason: o.reportedReason ?? null,
    failureStage: o.failureStage ?? null,
    failureClass: o.failureClass ?? null,
    cause: o.cause ?? null,
    action: o.action ?? null,
    owner: o.owner ?? null,
    told: o.told ?? null,
    prNumber: run.goalRow?.pr ?? null,
    goalStatus: run.goalRow?.status ?? null,
    prBranch: req?.branch?.startsWith('capsule/') ? 'capsule/<id>' : (req?.branch ?? null),
    prHeadValid: Boolean(req?.head && /^[a-f0-9]{40}$/.test(req.head) && req.head !== run.originalBase),
    prIsDraft: req?.isDraft ?? null,
    prBase: req?.base ?? null,
    reasonHasPrUrl: o.reason.includes('https://github.com/sim/repo/pull/1'),
    reasonHasChildResult: Boolean(req?.head && o.reason.includes(`CHILD_RESULT ${run.goalId} pr=1 head=${req.head}`)),
    bodyLastLine: o.bodyLastLine !== undefined ? normalizeRunText(o.bodyLastLine, run) : null,
    reason: normalizeRunText(o.reason, run),
    wallMinValid: typeof o.wallMin === 'number' && Number.isFinite(o.wallMin) && o.wallMin >= 0,
    peakRssMbValid: o.body === 'subagent'
      ? typeof o.peakRssMb === 'number' && Number.isFinite(o.peakRssMb) && o.peakRssMb > 0
      : o.peakRssMb === null,
    residenceKind: o.residence?.kind ?? null,
    residenceIdValid: o.residence
      ? (o.residence.kind === 'batch'
        ? /^batch:\d+$/.test(o.residence.id)
        : /^capsule:[a-z0-9-]+$/.test(o.residence.id))
      : false,
  };
}

export function verifyHarvestOutcomeRowParity(l2aPr: HarvestBatchRun, l2bPr: HarvestBatchRun, childPr: HarvestBatchRun) {
  const l2a = normalizeHarvestOutcomeContract(l2aPr);
  const l2b = normalizeHarvestOutcomeContract(l2bPr);
  const child = normalizeHarvestOutcomeContract(childPr);
  if (!l2a || !l2b || !child) {
    return { ok: false as const, reason: 'missing harvest outcome row', l2a, l2b, child };
  }
  const sharedEnvelope = (row: NonNullable<typeof l2a>) => ({
    goal: row.goal,
    class: row.class,
    bodyMatchesDriver: row.bodyMatchesDriver,
    reportedReason: row.reportedReason,
    failureStage: row.failureStage,
    failureClass: row.failureClass,
    cause: row.cause,
    action: row.action,
    owner: row.owner,
    told: row.told,
    prNumber: row.prNumber,
    goalStatus: row.goalStatus,
    prBranch: row.prBranch,
    prHeadValid: row.prHeadValid,
    prIsDraft: row.prIsDraft,
    prBase: row.prBase,
    reasonHasPrUrl: row.reasonHasPrUrl,
    reasonHasChildResult: row.reasonHasChildResult,
    wallMinValid: row.wallMinValid,
    peakRssMbValid: row.peakRssMbValid,
    residenceIdValid: row.residenceIdValid,
  });
  const sharedValid = [l2a, l2b, child].every(row =>
    row.goal === '<goal>'
    && row.class === 'pr'
    && row.bodyMatchesDriver
    && row.reportedReason === 'ok'
    && row.failureStage === 'S10'
    && row.failureClass === null
    && row.cause === null
    && row.action === null
    && row.owner === null
    && row.told === null
    && row.prNumber === 1
    && row.goalStatus === 'done'
    && row.prBranch === 'capsule/<id>'
    && row.prHeadValid
    && row.prIsDraft === true
    && row.prBase === 'main'
    && row.reasonHasPrUrl
    && row.reasonHasChildResult
    && row.wallMinValid
    && row.peakRssMbValid
    && row.residenceIdValid);
  const sharedParity = JSON.stringify(sharedEnvelope(l2a)) === JSON.stringify(sharedEnvelope(child))
    && JSON.stringify(sharedEnvelope(l2b)) === JSON.stringify(sharedEnvelope(child));
  const driversValid = l2a.body === 'subagent'
    && l2a.residenceKind === 'batch'
    && l2a.bodyLastLine === 'salvaged to https://github.com/sim/repo/pull/1 (draft · <branch>)'
    && l2a.reason === 'salvaged to https://github.com/sim/repo/pull/1 (draft · <branch>)\nCHILD_RESULT <goal> pr=1 head=<head-sha>'
    && l2b.body === 'subagent'
    && l2b.residenceKind === 'batch'
    && l2b.bodyLastLine === 'CHILD_RESULT <goal> pr=1 head=<head-sha>'
    && l2b.reason === 'started-from=<base-sha>\nThe requested change is complete and ready for handoff.\nCHILD_RESULT <goal> pr=1 head=<head-sha>\nhttps://github.com/sim/repo/pull/1\nCHILD_RESULT <goal> pr=1 head=<head-sha>'
    && child.body === 'child-harness'
    && child.residenceKind === 'child-harness'
    && child.bodyLastLine === 'CHILD_RESULT <goal> pr=1 head=<head-sha>'
    && child.reason === 'The requested change is complete.\nCHILD_RESULT <goal> pr=1 head=<head-sha>\nhttps://github.com/sim/repo/pull/1\nCHILD_RESULT <goal> pr=1 head=<head-sha>';
  const ok = sharedValid && sharedParity && driversValid;
  return ok
    ? { ok: true as const, l2a, l2b, child }
    : {
      ok: false as const,
      reason: !sharedValid
        ? 'harvest outcome contract field invalid'
        : !sharedParity
          ? 'harvest outcome shared envelope parity mismatch'
          : 'harvest outcome driver body/reason mismatch',
      l2a,
      l2b,
      child,
    };
}

export async function runPromiseKeptHarvestParity(ctx: SimWorldScenarioContext) {
  // C1: L2a (snapshot-backed), L2b, and child-harness commits produce identical harvest outcome rows.
  const l2aPr = await runHarvestedBatch(join(ctx.universeRoot, 'l2a-pr'), 'subagent', 'L2a', 'commit');
  const l2bPr = await runHarvestedBatch(join(ctx.universeRoot, 'l2b-pr'), 'subagent', 'L2b', 'commit');
  const childPr = await runHarvestedBatch(join(ctx.universeRoot, 'child-pr'), 'child-harness', 'L2b', 'commit');

  // Every field of the answer is compared: the outcome, the goal's row and the pull request itself. Only what names this one run is made
  // equal (its ids, its commit, its branch) and what was measured or follows from the kind of body is left out, by name. Of the free words of
  // a body the line that names its pull request counts.
  const ofTheRun = ['wallMin', 'peakRssMb', 'graphRunId', 'stageTimings', 'residence', 'walk', 'toolCalls', 'body', 'bodyPeakMb', 'checkPeakMb', 'expectedRamMb', 'bodyLastLine'];
  const normalize = (r: typeof l2aPr) => {
    const pr = r.requests[0];
    const own: [string | undefined, string][] = [[r.goalId, 'GOAL'], [pr?.head, 'HEAD'], [pr?.head?.slice(0, 12), 'HEAD'], [pr?.branch, 'BRANCH'], [r.envelope.id, 'GOAL']];
    const text = own.reduce((t, [id, name]) => id ? t.replaceAll(id, name) : t, JSON.stringify({ outcome: r.outcome, goal: r.goalRow, requests: r.requests }));
    return JSON.stringify(JSON.parse(text, (key, value) => ofTheRun.includes(key) ? undefined
      : key === 'reason' || key === 'summary' ? String(value).match(/^CHILD_RESULT .*$/gmu)?.at(-1) ?? value : value), null, 1);
  };
  const mainParityOk = !!l2aPr.outcome && !!l2bPr.outcome && !!childPr.outcome
    && l2aPr.outcome.class === 'pr'
    && l2aPr.outcome.body === 'subagent'
    && l2bPr.outcome.class === 'pr'
    && l2bPr.outcome.body === 'subagent'
    && childPr.outcome.class === 'pr'
    && childPr.outcome.body === 'child-harness'
    && l2aPr.goalRow?.pr === 1
    && l2bPr.goalRow?.pr === 1
    && childPr.goalRow?.pr === 1
    && normalize(l2aPr) === normalize(childPr)
    && normalize(l2bPr) === normalize(childPr);

  ctx.recorder.event('promise.main-commit-parity', {
    mainParityOk,
    l2a: l2aPr.outcome,
    l2b: l2bPr.outcome,
    child: childPr.outcome,
  });

  if (!mainParityOk) {
    return simWorldFailure(
      'C1 L2a/L2b/child-harness PR outcome parity mismatch',
      [l2aPr, l2bPr, childPr].map(normalize).join('\n'),
    );
  }


  const parity = verifyHarvestOutcomeRowParity(l2aPr, l2bPr, childPr);
  const parityOk = parity.ok;

  ctx.recorder.event('promise.full-row-parity', parity);
  ctx.recorder.event('promise.commit-parity', {
    parityOk,
    l2a: parity.l2a,
    l2b: parity.l2b,
    child: parity.child,
  });

  if (!parityOk) {
    return simWorldFailure(
      `C1 L2a/L2b/child-harness PR outcome parity mismatch: ${parity.reason}`,
      JSON.stringify({ l2a: parity.l2a, l2b: parity.l2b, child: parity.child }),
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
    || l2aRefused.outcome?.goal !== l2aRefused.goalId
    || l2aRefused.outcome?.body !== 'subagent'
    || l2aRefused.outcome?.class === 'pr'
    || l2aRefused.outcome?.class === 'no-change'
    || !l2aRefused.outcome?.failureStage
    || l2aRefused.goalRow?.pr != null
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
  return { ok: true as const, l2aPr, l2bPr, childPr };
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

      const parityResult = await runPromiseKeptHarvestParity(ctx);
      return parityResult.ok ? { ok: true } : parityResult;
    },
  },
];
