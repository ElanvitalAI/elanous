import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionDoorFor } from '../../../kit/fleet-conductor/mission-door.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { mainRedStatePath } from '../../../kit/silence-sources/index.js';
import { requestLandingRail } from '../../../cli/rail-ledger-cli.js';
import { loadLandTrainPolicyFile, mainRatchetGate, runShard, type LivePaths } from '../../../land-graph/train/live.js';
import { LAND_TRAIN_SITUATIONS, runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-AUTO-RECOVER-PROOF',
  title: '12-21 main ratchet red preserves throughput and launches one repair through the conductor',
  async run(ctx) {
    const root = ctx.universeRoot;
    const file = mainRedStatePath(root);
    const main = '88bb7547'.padEnd(40, '0');
    const id = 'MAIN-RED-88BB75470000';
    const merged = 'b'.repeat(40);
    const old = 'RATCHET_TEST (fail) llm-curve-door';
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ status: 'red', head: main, checkedAt: new Date().toISOString(), redSince: new Date().toISOString(), failingChecks: ['ratchet', old + ' [3ms]'] }));
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const rails: string[] = [];
    let fix = false;
    const gate = () => mainRatchetGate(root, () => main, async () => fix
      ? [{ number: 48792, title: '[OP] ' + id, state: 'OPEN', body: 'op-waiver:main-red' }] : [],
      undefined, undefined, async (pr, sha) => {
        await requestLandingRail(pr, sha, root, 'main ratchet repair', { stateRoot: root, emit: args => { rails.push(args.join(' ')); return true; } });
      });
    const active = gate();
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const paths = { stateRoot: root, ledgerFile: join(root, 'train.jsonl'), tools: root, repo: root } as LivePaths;
    const events: Record<string, unknown>[] = [];
    const rows = [48145, 47873, 48726].map(pr => ({ pr, note: 'p0' }));
    const worker = { host: 'fixture-' + ctx.seed, spot: false };
    const at = new Date(0).toISOString();
    const ports: TrainPorts = {
      main: async () => main,
      build: async (_, cars) => ({ commit: cars.map(c => c.pr).join('-'), merged: [...cars], conflicts: [] }),
      check: async () => ({ verdict: 'red', detail: old, signature: JSON.stringify(['ratchet', 1, [old]]) }),
      shards: {
        pool: async () => [worker],
        run: async (kind, host, commit, base, cars) => {
          if (kind !== 'ratchet') return { verdict: 'green', detail: kind };
          const own = cars.some(c => c.pr === 48726) ? '\nRATCHET_TEST (fail) new regression\nsrc/change-48726.ts' : '';
          return runShard(paths, policy, kind, host, commit, base, cars, undefined, undefined, {
            baseline: active, gates: [worker.host], resources: { facts: [{
              host: worker.host, roles: ['gate'], paid: false, paidApproved: true, hq: false, health: 'healthy',
              priority: 1, ncpu: 32, load1: 0, loadAt: new Date().toISOString(), memAvailGb: 64, note: null, source: 'ledger',
              readiness: { at: new Date().toISOString(), verdict: 'ready', failed: [] },
            }], ranked: [worker.host], slots: null },
            // Bare-main probes must not inherit the car-only regression.
            execute: async (_cmd, argv) => ({ rc: 1, out: old + ' [7ms]' + (argv[3] === main ? '' : own) + '\nRATCHET_PREFLIGHT result=failed log=logs/car.log' }),
          });
        },
      },
      history: () => Array.from({ length: 6 }, () => [{ at, event: 'train.check', verdict: 'red' }, { at, event: 'train.main-red' }]).flat(),
      situations: () => parseTrainSituations(readFileSync(LAND_TRAIN_SITUATIONS, 'utf8')),
      now: () => 0, ledger: e => { events.push(e); }, lesson() {},
      land: async () => ({ landed: true, detail: 'merged' }),
    };
    let runs = 0;
    const result = await serveQueue({
      mainRatchet: active, ledger: ports.ledger, wait: () => Bun.sleep(1), stop: () => runs > 0,
      queue: { read: () => rows, take: prs => { for (const pr of prs) rows.splice(rows.findIndex(r => r.pr === pr), 1); }, requeue() {} },
      resolve: async prs => ({ cars: prs.map(pr => ({ pr, head: String(pr), files: [`src/change-${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] }),
      runTrain: cars => runLandTrain(cars, ports, policy, { root: join(root, 'graph-' + ++runs) }),
    }, policy);
    await gate().pin();
    const { launches, deps } = placeRepair(dir, worker.host, new Date());
    fix = true;
    const preferred = await gate().pin();
    await active.landed(48792, merged);
    await gate().landed(48792, merged);
    const status = JSON.parse(readFileSync(file, 'utf8'));
    const actual = { result, preferred, goals: Object.keys(readLedger(deps).goals), launches: launches.length, rails, status,
      knobs: events.filter(e => e.event === 'train.adapt') };
    ctx.recorder.event('recovery', actual);
    if (result.landed.sort().join() !== '47873,48145' || result.culprits.join() !== '48726' || actual.knobs.length ||
      preferred !== 48792 || actual.goals.join() !== id || launches.length !== 1 || !launches[0]?.includes('op-waiver:main-red') ||
      status.status !== 'verify' || status.head !== merged || rails.length !== 1 || !rails[0]?.includes('rail.now'))
      return { ok: false, reason: 'main-red recovery mismatch', diff: JSON.stringify(actual) };
    return { ok: true };
  },
}];

export function placeRepair(dir: string, host: string, now: Date, more: Partial<ConductorPorts> = {}) {
    const launches: string[] = [];
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { 'main-red': 'mission' }, spot: {} }, limited: {} }));
    const unexpected = (): never => { throw Error('unexpected placement port'); };
    const fleet: ConductorPorts = {
      boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
      readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected, mail: unexpected,
      prView: () => null, hosts: () => [host], preemptible: () => false, launch: unexpected, openRepairs: () => [],
      missionAvailable: () => missionDoorFor({ nativeLogin: true, relayCli: true, relayEnabled: false, relayUrl: null }),
      accountPin: () => ({ account: null, why: 'sim' }),
      launchMission: (_, __, goal) => { launches.push(goal); return { ok: true, id: 'sim-repair' }; },
      readMission: () => ({ status: 'running', id: 'sim-repair' }),
      ...more,
    };
    const loaded = loadFleetConductorPolicy();
    // source: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement
    const policy = { ...loaded, yield: { ...loaded.yield, capsuleShare: 0 } };
    const deps = { dir, now, policy, ports: fleet, runId: 'sim' };
    nodePlace(deps);
    nodePlace(deps);
    return { launches, deps };
}
