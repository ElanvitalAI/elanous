// Done-when: In one tick with 2 implement goals, 3 land-repair goals, 1 local host with 3 batch rooms (listed first) and 4 idle spots,
// nodePlace places the 2 implement goals on idle preemptible spots and all 3 land-repair goals on the local host.
// Done-when: When no idle spot exists (all held, busy, or hot), cell goals go to local hosts in the exact existing untried-then-route order.
// Done-when: Within spot hosts and within local hosts, untried hosts stay ahead of tried hosts in resource-facts order, and a failed spot launch spills to local in the same tick.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  hostBatchRoom,
  loadFleetConductorPolicy,
  nodePlace,
  readLedger,
  type BatchGoalRow,
  type ConductorDeps,
  type ConductorPorts,
  type GoalRow,
  type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadFleetBatchPolicy, type BatchHost } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-11T15:40:00.000Z');

function basePorts(over: Partial<ConductorPorts>): ConductorPorts {
  const no = (): never => { throw new Error('not in this scene'); };
  return {
    boards: () => ['0.4.12'],
    throughput: () => ({ lands: null, target: null }),
    boardList: () => [],
    boardSet: () => true,
    brain: async () => null,
    hosts: () => [],
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: () => ({ ok: true, detail: 'launched' }),
    readBatch: () => null,
    pregateStart: no,
    pregatePoll: () => null,
    // FLEET-NO-PUSH-FOREIGN-PR: the repaired PRs are the fleet's own branches
    prView: (pr: number) => ({ state: 'OPEN', isDraft: true, head: 'a'.repeat(40), branch: `fleet/land-repair-${pr}`, title: `fleet: repair ${pr}`, labels: [] }),
    prReady: () => false,
    mail: () => false,
    ...over,
  };
}

function goalRow(id: string, kind: string, atOffsetSec: number, extra: Partial<GoalRow> = {}): GoalRow {
  return {
    id,
    version: '0.4.12',
    kind,
    world: 'fleet',
    priority: 'P0',
    title: id,
    done: `${id} done`,
    route: 'goal',
    why: 'sim',
    status: 'verified',
    attempts: 0,
    at: new Date(NOW.getTime() + atOffsetSec * 1000).toISOString(),
    goal: `Goal ${id}`,
    triedHosts: [],
    ...extra,
  };
}

function measuredHost(hostname: string, cpus: number, ramSlots: number): BatchHost {
  const batchPolicy = loadFleetBatchPolicy();
  const perCapsuleMb = batchPolicy.capsuleRssMb + batchPolicy.testPeakMb;
  const ramMb = perCapsuleMb * ramSlots + batchPolicy.osReserveMb;
  return { hostname, cpus, load1: 0, totalRamMb: ramMb, freeRamMb: ramMb };
}

function writeLedger(dir: string, ledger: Ledger): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
}

export interface SpotEligibleFirstSceneResult {
  readonly mixedTick: {
    readonly localRoomCap: number;
    readonly outcome: string;
    readonly left: number;
    readonly launched: ReadonlyArray<{ readonly host: string; readonly goals: readonly string[] }>;
    readonly goalHosts: Readonly<Record<string, string | null>>;
  };
  readonly noIdleSpot: {
    readonly outcome: string;
    readonly left: number;
    readonly launched: ReadonlyArray<{ readonly host: string; readonly goals: readonly string[] }>;
    readonly goalHosts: Readonly<Record<string, string | null>>;
  };
  readonly untriedOrder: {
    readonly spotHost: string | null;
    readonly localHost: string | null;
  };
  readonly spotSpillover: {
    readonly outcome: string;
    readonly tried: readonly string[];
    readonly goalHost: string | null;
  };
}

export function runSpotEligibleFirstScene(root: string): SpotEligibleFirstSceneResult {
  const policy = loadFleetConductorPolicy();
  const coresPerBatch = policy.placement.hostCoresPerBatch;
  const repairKind = policy.board.kinds.find(k => k.repairsPr)?.kind ?? 'land-repair';

  // ── Case 1 (C1 + U1): 1 local host with 3 batch rooms (listed first) + 4 idle spots; 2 implement + 3 land-repair ──
  const dir1 = join(root, 'mixed-tick');
  const local1 = measuredHost('local-1', coresPerBatch * 3, 3);
  const spotNames = ['spot-1', 'spot-2', 'spot-3', 'spot-4'] as const;
  const hostFacts1: Record<string, BatchHost> = {
    'local-1': local1,
    ...Object.fromEntries(spotNames.map(h => [h, measuredHost(h, coresPerBatch, 1)])),
  };
  const launched1: Array<{ host: string; goals: string[] }> = [];
  const d1: ConductorDeps = {
    now: NOW,
    dir: dir1,
    runId: 'run-mixed-tick',
    policy,
    ports: basePorts({
      hosts: () => ['local-1', ...spotNames],
      preemptible: (h) => h.startsWith('spot-'),
      batchHost: (h) => hostFacts1[h] ?? null,
      loadPerCpu: () => 0,
      launch: (host: string, _b: string, goals: readonly BatchGoalRow[]) => {
        launched1.push({ host, goals: goals.map(g => g.id) });
        return { ok: true, detail: 'launched' };
      },
    }),
  };
  const mixedGoals = [
    goalRow('OP-IMPL-1', 'implement', 1),
    goalRow('OP-IMPL-2', 'implement', 2),
    goalRow('LAND-REPAIR-101', repairKind, 3),
    goalRow('LAND-REPAIR-102', repairKind, 4),
    goalRow('LAND-REPAIR-103', repairKind, 5),
  ];
  writeLedger(dir1, {
    goals: Object.fromEntries(mixedGoals.map(g => [g.id, g])),
    batches: {},
    pregates: {},
  });
  const localRoomCap = hostBatchRoom(d1, readLedger(d1), 'local-1').cap;
  const out1 = nodePlace(d1);
  const after1 = readLedger(d1);
  const goalHosts1 = Object.fromEntries(mixedGoals.map(g => [g.id, after1.goals[g.id]?.host ?? null]));

  // ── Case 2 (E1): no idle spot (all held · busy · hot) → cell goals go to local hosts in existing route order ──
  const dir2 = join(root, 'no-idle-spot');
  const hostFacts2: Record<string, BatchHost | null> = {
    'local-1': measuredHost('local-1', coresPerBatch, 1),
    'local-2': measuredHost('local-2', coresPerBatch, 1),
    'spot-held': measuredHost('spot-held', coresPerBatch, 1),
    'spot-busy': measuredHost('spot-busy', coresPerBatch, 1),
    'spot-hot': null,
  };
  const launched2: Array<{ host: string; goals: string[] }> = [];
  const d2: ConductorDeps = {
    now: NOW,
    dir: dir2,
    runId: 'run-no-idle-spot',
    policy,
    ports: basePorts({
      hosts: () => ['local-1', 'local-2', 'spot-held', 'spot-busy', 'spot-hot'],
      preemptible: (h) => h.startsWith('spot-'),
      batchHost: (h) => hostFacts2[h] ?? null,
      loadPerCpu: (h) => (h === 'spot-hot' ? policy.placement.hostLoadPerCpuMax : 0),
      launch: (host: string, _b: string, goals: readonly BatchGoalRow[]) => {
        launched2.push({ host, goals: goals.map(g => g.id) });
        return { ok: true, detail: 'launched' };
      },
    }),
  };
  const fallbackGoals = [
    goalRow('OP-FALLBACK-1', 'implement', 1),
    goalRow('OP-FALLBACK-2', 'implement', 2),
  ];
  writeLedger(dir2, {
    goals: Object.fromEntries(fallbackGoals.map(g => [g.id, g])),
    batches: {
      'fc-busy-spot': {
        id: 'fc-busy-spot',
        host: 'spot-busy',
        goals: ['OTHER-GOAL'],
        at: NOW.toISOString(),
        state: 'placed',
        account: null,
      },
    },
    pregates: {},
    hostHolds: {
      'spot-held': {
        until: new Date(NOW.getTime() + 30 * 60_000).toISOString(),
        why: 'infra hold',
        at: NOW.toISOString(),
      },
    },
  });
  const out2 = nodePlace(d2);
  const after2 = readLedger(d2);
  const goalHosts2 = Object.fromEntries(fallbackGoals.map(g => [g.id, after2.goals[g.id]?.host ?? null]));

  // ── Case 3: untried hosts stay ahead of tried hosts within spot and within local ──
  const dir3a = join(root, 'untried-spot');
  const d3a: ConductorDeps = {
    now: NOW,
    dir: dir3a,
    runId: 'run-untried-spot',
    policy,
    ports: basePorts({
      hosts: () => ['local-1', 'spot-tried', 'spot-fresh'],
      preemptible: (h) => h.startsWith('spot-'),
      batchHost: (h) => measuredHost(h, coresPerBatch, 1),
      loadPerCpu: () => 0,
    }),
  };
  writeLedger(dir3a, {
    goals: { 'OP-TRY-SPOT': goalRow('OP-TRY-SPOT', 'implement', 1, { triedHosts: ['spot-tried'] }) },
    batches: {},
    pregates: {},
  });
  nodePlace(d3a);
  const spotHost = readLedger(d3a).goals['OP-TRY-SPOT']?.host ?? null;

  const dir3b = join(root, 'untried-local');
  const d3b: ConductorDeps = {
    now: NOW,
    dir: dir3b,
    runId: 'run-untried-local',
    policy,
    ports: basePorts({
      hosts: () => ['local-tried', 'local-fresh', 'spot-held'],
      preemptible: (h) => h.startsWith('spot-'),
      batchHost: (h) => measuredHost(h, coresPerBatch, 1),
      loadPerCpu: () => 0,
    }),
  };
  writeLedger(dir3b, {
    goals: { 'OP-TRY-LOCAL': goalRow('OP-TRY-LOCAL', 'implement', 1, { triedHosts: ['local-tried'] }) },
    batches: {},
    pregates: {},
    hostHolds: {
      'spot-held': {
        until: new Date(NOW.getTime() + 30 * 60_000).toISOString(),
        why: 'infra hold',
        at: NOW.toISOString(),
      },
    },
  });
  nodePlace(d3b);
  const localHost = readLedger(d3b).goals['OP-TRY-LOCAL']?.host ?? null;

  // ── Case 4: spot launch failure spills the implement goal to local in the same tick ──
  const dir4 = join(root, 'spot-spillover');
  const tried4: string[] = [];
  const d4: ConductorDeps = {
    now: NOW,
    dir: dir4,
    runId: 'run-spot-spillover',
    policy,
    ports: basePorts({
      hosts: () => ['local-1', 'spot-fail'],
      preemptible: (h) => h.startsWith('spot-'),
      batchHost: (h) => measuredHost(h, coresPerBatch, 1),
      loadPerCpu: () => 0,
      launch: (host: string) => {
        tried4.push(host);
        return host === 'spot-fail' ? { ok: false, detail: 'ssh connection refused' } : { ok: true, detail: 'launched' };
      },
    }),
  };
  writeLedger(dir4, {
    goals: { 'OP-SPILL-1': goalRow('OP-SPILL-1', 'implement', 1) },
    batches: {},
    pregates: {},
  });
  const out4 = nodePlace(d4);
  const goalHost4 = readLedger(d4).goals['OP-SPILL-1']?.host ?? null;

  return {
    mixedTick: {
      localRoomCap,
      outcome: String(out1.outcome),
      left: Number(out1.left ?? -1),
      launched: launched1,
      goalHosts: goalHosts1,
    },
    noIdleSpot: {
      outcome: String(out2.outcome),
      left: Number(out2.left ?? -1),
      launched: launched2,
      goalHosts: goalHosts2,
    },
    untriedOrder: { spotHost, localHost },
    spotSpillover: {
      outcome: String(out4.outcome),
      tried: tried4,
      goalHost: goalHost4,
    },
  };
}

const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-PLACE-SPOT-ELIGIBLE-FIRST',
  title: 'nodePlace places spot-eligible implement goals on idle spots before local hosts so local batch room stays open for land-repair goals',
  async run(ctx) {
    ctx.recorder.step('fleet-place-spot-eligible-first');
    const r = runSpotEligibleFirstScene(ctx.universeRoot);
    const checks = [
      {
        ok: r.mixedTick.localRoomCap === 3 && r.mixedTick.outcome === 'placed' && r.mixedTick.left === 0,
        reason: 'mixed tick did not place all 5 goals in one tick with 3 local batch rooms',
      },
      {
        ok: eq(r.mixedTick.goalHosts, {
          'OP-IMPL-1': 'spot-1',
          'OP-IMPL-2': 'spot-2',
          'LAND-REPAIR-101': 'local-1',
          'LAND-REPAIR-102': 'local-1',
          'LAND-REPAIR-103': 'local-1',
        }),
        reason: 'implement goals were not placed on idle spots ahead of local or land-repair goals did not land on local-1',
      },
      {
        ok: eq(r.mixedTick.launched, [
          { host: 'spot-1', goals: ['OP-IMPL-1'] },
          { host: 'spot-2', goals: ['OP-IMPL-2'] },
          { host: 'local-1', goals: ['LAND-REPAIR-101', 'LAND-REPAIR-102', 'LAND-REPAIR-103'] },
        ]),
        reason: 'launch arguments did not send implement goals to spots and all 3 land-repairs to local-1',
      },
      {
        ok: r.noIdleSpot.outcome === 'placed' && r.noIdleSpot.left === 0 && eq(r.noIdleSpot.launched, [
          { host: 'local-1', goals: ['OP-FALLBACK-1'] },
          { host: 'local-2', goals: ['OP-FALLBACK-2'] },
        ]) && eq(r.noIdleSpot.goalHosts, { 'OP-FALLBACK-1': 'local-1', 'OP-FALLBACK-2': 'local-2' }),
        reason: 'with no idle spot (held/busy/hot), cell goals did not go to local hosts in existing route order',
      },
      {
        ok: r.untriedOrder.spotHost === 'spot-fresh' && r.untriedOrder.localHost === 'local-fresh',
        reason: 'untried-host-first order was not preserved within spot and local groups',
      },
      {
        ok: r.spotSpillover.outcome === 'placed' && eq(r.spotSpillover.tried, ['spot-fail', 'local-1']) && r.spotSpillover.goalHost === 'local-1',
        reason: 'a failed spot launch did not spill the implement goal to local-1 in the same tick',
      },
    ];
    for (const check of checks) ctx.recorder.event('conductor.check', check);
    const failed = checks.find(c => !c.ok);
    return failed ? { ok: false, diff: `${failed.reason} — ${JSON.stringify(r)}`, reason: failed.reason } : { ok: true };
  },
}];
