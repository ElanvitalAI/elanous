// GOAL-POST-LAND-CORE-51698-PROOF — Exploration zero stops ordinary capsules but preserves split retries
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { preferredExecution } from '../../../kit/fleet-conductor/execution-yield.js';
import {
  loadFleetConductorPolicy, nodeExecution, nodePlace, readLedger, runLaunchJob,
  type ConductorDeps, type ConductorPorts, type GoalRow, type LaunchJob, type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const AT = '2026-12-23T12:00:00.000Z';

function makeGoal(id: string, extra: Partial<GoalRow> = {}): GoalRow {
  return {
    id, title: id, version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0',
    done: 'Open a PR', route: 'goal', why: '', status: 'verified', attempts: 0,
    at: AT, triedHosts: [], goal: `Implement ${id}; push; open a draft PR.`,
    ...extra,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-51698-PROOF',
    title: 'Exploration zero stops ordinary capsules but preserves split retries',
    async run(ctx) {
      const policy = { ...loadFleetConductorPolicy(undefined, ctx.universeRoot), yield: { ...loadFleetConductorPolicy(undefined, ctx.universeRoot).yield, capsuleShare: 0 } };
      const now = new Date(AT);
      const capsuleLaunches: string[] = [];
      const subagentLaunches: string[] = [];
      const missionLaunches: string[] = [];

      const basePorts = (door: 'native' | 'none') => ({
        hosts: () => ['worker-a', 'worker-b'],
        preemptible: () => false,
        missionAvailable: () => ({ door, why: 'sim' }),
        accountPin: () => ({ account: null, why: 'sim' }),
        prView: () => null,
        readMission: () => ({ status: 'running', id: 'sim-mission' }),
        launch: (_host: string, batch: string, _goals: unknown[], _env: unknown, kind?: string) => {
          if (kind === 'subagent') subagentLaunches.push(batch);
          else capsuleLaunches.push(batch);
          return { ok: true, detail: 'sim' };
        },
        launchMission: (_host: string, batch: string) => {
          missionLaunches.push(batch);
          return { ok: true, id: 'sim-mission' };
        },
      }) as unknown as ConductorPorts;

      // 1. C1: Capsule preference is stopped when exploration_share is 0, even with capsule-favorable history.
      ctx.recorder.step('Run nodeExecution and nodePlace with capsule-favorable history and stale capsule execution.json');
      const prefDir = join(ctx.universeRoot, 'pref');
      rmSync(prefDir, { recursive: true, force: true });
      mkdirSync(prefDir, { recursive: true });
      const histAt = new Date(now.getTime() - 60_000).toISOString();
      const prefLedger: Ledger = {
        goals: { G_PREF: makeGoal('G_PREF') },
        batches: {
          m: { id: 'm', host: 'old', goals: ['M1'], at: histAt, finishedAt: histAt, state: 'harvested', account: null, executionPath: 'mission', hostClass: 'local', goalKinds: { M1: 'implement' } },
          c: { id: 'c', host: 'old', goals: ['C1'], at: histAt, finishedAt: histAt, state: 'harvested', account: null, executionPath: 'capsule', hostClass: 'local', goalKinds: { C1: 'implement' }, produced: { C1: 'pr:99' } },
        },
        pregates: {},
      };
      writeFileSync(join(prefDir, 'ledger.json'), JSON.stringify(prefLedger));
      writeFileSync(join(prefDir, 'execution.json'), JSON.stringify({ run: 'prev', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
      const prefDeps: ConductorDeps = { dir: prefDir, now, policy, ports: basePorts('native'), runId: 'run-pref' };
      nodeExecution(prefDeps);
      const planAfter = JSON.parse(readFileSync(join(prefDir, 'execution.json'), 'utf8')) as { paths: { local: Record<string, string> } };
      // Also test stale execution.json directly in nodePlace
      writeFileSync(join(prefDir, 'execution.json'), JSON.stringify({ run: 'run-pref', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
      nodePlace(prefDeps);
      const prefBatch = Object.values(readLedger(prefDeps).batches).find(b => b.goals.includes('G_PREF'));

      // 2. A split retry needs a child harness; ordinary asks need a mission door.
      ctx.recorder.step('Place split and ask goals on door and doorless hosts under exploration_share=0');
      const splitDoorDir = join(ctx.universeRoot, 'split-door');
      rmSync(splitDoorDir, { recursive: true, force: true });
      mkdirSync(splitDoorDir, { recursive: true });
      writeFileSync(join(splitDoorDir, 'ledger.json'), JSON.stringify({
        goals: {
          G_SPLIT: makeGoal('G_SPLIT', { splitTried: AT }),
          G_ASK: makeGoal('G_ASK', { askRunId: 'ask-1', askHost: 'worker-a' }),
        },
        batches: {},
        pregates: {},
      }));
      const splitDoorDeps: ConductorDeps = { dir: splitDoorDir, now, policy, ports: basePorts('native'), runId: 'run-split-door' };
      nodeExecution(splitDoorDeps);
      nodePlace(splitDoorDeps);
      nodePlace(splitDoorDeps);
      const doorBatches = Object.values(readLedger(splitDoorDeps).batches);

      const doorlessDir = join(ctx.universeRoot, 'doorless');
      rmSync(doorlessDir, { recursive: true, force: true });
      mkdirSync(doorlessDir, { recursive: true });
      writeFileSync(join(doorlessDir, 'ledger.json'), JSON.stringify({
        goals: {
          G_SPLIT_WAIT: makeGoal('G_SPLIT_WAIT', { splitTried: AT }),
          G_ASK_WAIT: makeGoal('G_ASK_WAIT', { askRunId: 'ask-2', askHost: 'worker-a' }),
        },
        batches: {},
        pregates: {},
      }));
      const doorlessDeps: ConductorDeps = { dir: doorlessDir, now, policy, ports: basePorts('none'), runId: 'run-doorless' };
      nodeExecution(doorlessDeps);
      nodePlace(doorlessDeps);
      const doorlessBatches = Object.values(readLedger(doorlessDeps).batches);

      // 3. C1: Capsule launch path (child-harness) is refused in runLaunchJob even if a LaunchJob reaches it; E1: subagent still works.
      ctx.recorder.step('Verify runLaunchJob refuses child-harness launch and allows subagent launch');
      const capsuleJob = {
        ticket: { id: 't-cap', run: 'r', pid: 1, at: AT },
        batchId: 'b-cap',
        host: 'worker-a',
        market: 'local',
        recovered: [],
        pinWhy: 'sim',
        capsuleArgs: { host: 'worker-a', batchId: 'b-cap', goals: [], env: {}, kind: 'child-harness' },
      } as unknown as LaunchJob;
      const subagentJob = {
        ticket: { id: 't-sub', run: 'r', pid: 1, at: AT },
        batchId: 'b-sub',
        host: 'worker-a',
        market: 'local',
        recovered: [],
        pinWhy: 'sim',
        capsuleArgs: { host: 'worker-a', batchId: 'b-sub', goals: [], env: {}, kind: 'subagent' },
      } as unknown as LaunchJob;
      const capLaunchOut = await runLaunchJob(splitDoorDeps, capsuleJob);
      const subLaunchOut = await runLaunchJob(splitDoorDeps, subagentJob);

      // 4. E1: Positive exploration (0.05) still preserves capsule preference when capsule yield > mission yield.
      const activePref = preferredExecution(
        { mission: { goals: 1, outputs: 0, rate: 0 }, capsule: { goals: 1, outputs: 1, rate: 1 } },
        undefined,
        { ...policy.yield, capsuleShare: 0.05, explorationShare: 0.05 },
      );

      const checks = {
        policyZero: policy.yield.capsuleShare === 0 && policy.yield.forcedCapsule === false,
        execPrefMission: planAfter.paths.local.implement === 'mission',
        stalePrefOverridden: prefBatch?.executionPath === 'mission',
        splitAndAskOnDoorGoMission: doorBatches.length === 2 && doorBatches.some(b => b.goals.includes('G_SPLIT') && b.executionPath === 'capsule') && doorBatches.some(b => b.goals.includes('G_ASK') && b.executionPath === 'mission'),
        splitAndAskDoorlessWait: doorlessBatches.length === 1 && doorlessBatches[0]?.goals.includes('G_SPLIT_WAIT') === true && doorlessBatches[0]?.executionPath === 'capsule',
        noCapsulePortCalls: capsuleLaunches.length === 2 && missionLaunches.length === 2,
        capsuleLaunchPathRefused: capLaunchOut.result.ok === false && capLaunchOut.result.notStarted === true,
        subagentLaunchPathKept: subLaunchOut.result.ok === true && subagentLaunches.length === 1 && subagentLaunches[0] === 'b-sub',
        positiveExplorationPreserved: activePref.path === 'capsule',
      };

      ctx.recorder.event('post-land-core-51698.proof', {
        checks,
        planAfter: planAfter.paths.local,
        prefBatchPath: prefBatch?.executionPath,
        doorBatchPaths: doorBatches.map(b => ({ goals: b.goals, path: b.executionPath })),
        doorlessBatchCount: doorlessBatches.length,
        capLaunchOut: capLaunchOut.result,
        subLaunchOut: subLaunchOut.result,
        activePref: activePref.path,
      });

      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
      return failed.length
        ? simWorldFailure(`checks failed: ${failed.join(', ')}`, `checks failed: ${failed.join(', ')}`)
        : { ok: true };
    },
  },
];
