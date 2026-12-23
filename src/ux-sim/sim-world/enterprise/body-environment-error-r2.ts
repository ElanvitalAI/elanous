// BODY-ENVIRONMENT-ERROR-R2 — Body environment errors: finish the four review findings of #50480
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENVIRONMENT_REFUSAL } from '../../../kit/fleet-conductor/body-environment.js';
import { liveDeps, loadFleetConductorPolicy, missionStartupFailure, nodeHarvest, nodePlace, nodeReport, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios as fleetScenes } from '../fleet/body-environment-error.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const START = '2026-12-22T03:00:00.000Z';
const at = (min: number) => new Date(Date.parse(START) + min * 60_000);
const goalRow = (id: string, status: GoalRow['status'], batch?: string): GoalRow => ({
  id, title: id, version: '0.4.24', kind: 'implement', world: 'enterprise', priority: 'P0',
  done: '', route: 'goal', why: '', status, attempts: 0, at: START, triedHosts: [],
  goal: `Synthetic ${id}`, isolationTags: ['verb:make'], ...(batch ? { batch } : {}),
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BODY-ENVIRONMENT-ERROR-R2',
    title: 'Body environment errors: finish the four review findings of #50480',
    async run(ctx) {
      const policy = loadFleetConductorPolicy();
      const checks: Record<string, unknown> = {};

      // 1. Both fleet scenes run the real nodePlace.
      for (const id of ['BODY-ENVIRONMENT-BREAKER', 'BODY-BRAIN-PAIR']) {
        const scene = fleetScenes.find(s => s.id === id);
        if (!scene) return simWorldFailure(`missing scene ${id}`, `missing scene ${id}`);
        const res = await scene.run({ ...ctx, scenarioId: id, universeRoot: join(ctx.universeRoot, id) });
        if (!res.ok) return res;
        checks[id] = res.ok;
      }

      // 2. nodeReport excludes environment errors from goals_to_pr_ratio and top_drops (mixed + all-environment batches).
      const yieldDir = join(ctx.universeRoot, 'state', 'yield');
      mkdirSync(yieldDir, { recursive: true });
      writeFileSync(join(yieldDir, 'ledger.json'), JSON.stringify({
        pregates: {},
        goals: { e1: goalRow('e1', 'placed', 'all-env'), e2: goalRow('e2', 'placed', 'mixed'), r1: goalRow('r1', 'placed', 'mixed') },
        batches: {
          'all-env': { id: 'all-env', host: 'pad-1', goals: ['e1'], at: START, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local' },
          mixed: { id: 'mixed', host: 'pad-2', goals: ['e2', 'r1'], at: START, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local' },
        },
      }));
      const replies: Record<string, string> = {
        'all-env': JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'e1', state: 'refused', summary: ENVIRONMENT_REFUSAL }] }),
        mixed: JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [
          { id: 'e2', state: 'refused', summary: ENVIRONMENT_REFUSAL },
          { id: 'r1', state: 'failed', summary: 'tests are red', measurement: { minutes: 5 } },
        ] }),
      };
      nodeHarvest({ dir: yieldDir, now: at(10), runId: 'sim-yield', policy, ports: { mail: () => true, readBatch: (_h: string, id: string) => replies[id]! } as unknown as ConductorPorts });
      nodeReport({ dir: yieldDir, now: at(10), runId: 'sim-report', policy });
      const tick = JSON.parse(readFileSync(join(yieldDir, 'last-tick.json'), 'utf8')) as {
        kpi: { runs: number; goals_to_pr_ratio: number | null };
        top_drops: Array<{ cls: string; n: number }>;
      };
      checks.yield = { runs: tick.kpi.runs, ratio: tick.kpi.goals_to_pr_ratio, topDrops: tick.top_drops };

      // 3. Repeated refused launch opens the breaker, then probes 1 goal after hold_min.
      const breakerDir = join(ctx.universeRoot, 'state', 'breaker');
      mkdirSync(breakerDir, { recursive: true });
      writeFileSync(join(breakerDir, 'ledger.json'), JSON.stringify({
        pregates: {}, batches: {},
        goals: { b1: goalRow('b1', 'verified'), b2: goalRow('b2', 'verified'), b3: goalRow('b3', 'verified') },
      }));
      let refuseMode = true;
      const launched: number[] = [];
      const breakerPorts = {
        hosts: () => ['pad-1'],
        batchHost: () => null,
        accountPin: () => ({ account: null, why: 'sim' }),
        launch: (_h: string, _id: string, goals: ReadonlyArray<{ id: string }>) => {
          if (refuseMode) return { ok: false, notStarted: true, detail: ENVIRONMENT_REFUSAL };
          launched.push(goals.length);
          return { ok: true, detail: 'launched' };
        },
        mergedOnMain: () => false,
      } as unknown as ConductorPorts;
      const firstPlace = nodePlace({ dir: breakerDir, now: at(1), runId: 'sim-b1', policy, ports: breakerPorts });
      const heldPlace = nodePlace({ dir: breakerDir, now: at(2), runId: 'sim-b2', policy, ports: breakerPorts });
      const heldCount = launched.length;
      refuseMode = false;
      const probePlace = nodePlace({ dir: breakerDir, now: at(22), runId: 'sim-b3', policy, ports: breakerPorts });
      checks.breaker = {
        firstOutcome: firstPlace.outcome,
        heldCount,
        heldCode: (heldPlace.holds as Array<{ code: string }> | undefined)?.some(h => h.code === 'body-environment') ?? false,
        probeOutcome: probePlace.outcome,
        probeGoals: launched,
      };

      // 4. Mission startup failure caused by the environment guard is classified as environment.
      const missionDir = join(ctx.universeRoot, 'state', 'mission');
      mkdirSync(missionDir, { recursive: true });
      const summary = missionStartupFailure(`failed\n${ENVIRONMENT_REFUSAL}`)!;
      writeFileSync(join(missionDir, 'ledger.json'), JSON.stringify({
        pregates: {},
        goals: { m1: goalRow('m1', 'placed', 'bm1') },
        batches: { bm1: { id: 'bm1', host: 'pad-1', goals: ['m1'], at: START, state: 'placed', account: null, executionPath: 'mission', hostClass: 'local' } },
      }));
      nodeHarvest({ dir: missionDir, now: at(1), runId: 'sim-m', policy, ports: { mail: () => true, readMission: () => ({ status: 'failed' as const, summary }) } as unknown as ConductorPorts });
      const ml = readLedger({ dir: missionDir });
      checks.mission = {
        status: ml.goals.m1!.status,
        cls: ml.goals.m1!.cls,
        attempts: ml.goals.m1!.attempts,
        outcome: ml.batches.bm1!.outcomes?.[0]?.class,
      };

      // 5. The launch of the live conductor asks the same question before it touches the pad; only its ssh and scp are replaced.
      // This universe is a test one, so production work must not leave from here and ordinary work may.
      const liveDir = join(ctx.universeRoot, 'state', 'live');
      mkdirSync(liveDir, { recursive: true });
      const log = join(liveDir, 'remote.log'), hop = join(liveDir, 'hop');
      writeFileSync(hop, `#!/bin/sh\necho called >> '${log}'\ncat >/dev/null\nexit 0\n`);
      chmodSync(hop, 0o755);
      const { ports } = liveDeps({ input: { vars: { seatState: liveDir, stateRoot: liveDir } } } as never,
        { policy: { ...policy, placement: { ...policy.placement, sshArgv: [hop], scpArgv: [hop], remoteWork: join(liveDir, 'pad') } }, hostHoldReason: () => null });
      const go = (id: string, env: Record<string, string>) => {
        const reply = ports.launch('pad-1', id, [{ id: 'G1', goal: 'do G1', files: [] }], env);
        return { ok: reply.ok, environment: (reply.detail ?? '').startsWith(ENVIRONMENT_REFUSAL), padTouched: existsSync(log) };
      };
      checks.live = { production: go('b-prod', { ELANOUS_CAPSULE_PROD_DISPATCH: '1' }), ordinary: go('b-test', {}) };

      const want = {
        'BODY-ENVIRONMENT-BREAKER': true,
        'BODY-BRAIN-PAIR': true,
        yield: { runs: 1, ratio: 0, topDrops: [{ cls: 'unclassified', n: 1 }] },
        breaker: { firstOutcome: 'refused', heldCount: 0, heldCode: true, probeOutcome: 'placed', probeGoals: [1] },
        mission: { status: 'verified', cls: 'environment', attempts: 0, outcome: 'environment' },
        live: { production: { ok: false, environment: true, padTouched: false }, ordinary: { ok: true, environment: false, padTouched: true } },
      };
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4 });
      return JSON.stringify(checks) === JSON.stringify(want)
        ? { ok: true }
        : simWorldFailure('BODY-ENVIRONMENT-ERROR-R2 mismatch', JSON.stringify({ got: checks, want }));
    },
  },
];
