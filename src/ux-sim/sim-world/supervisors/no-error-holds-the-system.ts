import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { holdsPath, readHolds, vetoFor, type PrInfo } from '../../../land-graph/land-graph.js';
import { admittedWorkers } from '../fleet/admitted-workers.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodePlace, readLedger, saveLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairAgainManyDoor } from '../../../kit/fleet-conductor/repair-again.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FAULTS = [
  ['landing', 'HQ stopped renewing this body'],
  ['install', 'no space left on device'],
  ['placement', 'child-harness spawn: Command failed: git checkout'],
  ['spot', 'review fallback: GLM review is prohibited'],
  ['judging', 'git worktree add failed'],
  ['review', 'ssh: connect to host review port 22: connection timed out'],
  ['mail', '본부는 unknown gen unknown'],
] as const;

const head = (pr: number) => `${pr}`.repeat(40).slice(0, 40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NO-ERROR-HOLDS-THE-SYSTEM-FAILURE-ISOLATION',
  title: 'Each ordinary failure holds only its PR, server, or job and creates a bounded repair goal',
  async run({ universeRoot: root, recorder }) {
    const seatState = join(root, 'seat-state');
    const dir = join(root, 'no-error-holds');
    mkdirSync(dir, { recursive: true });
    const policy = loadFleetConductorPolicy();
    let clock = Date.now();
    const hosts = [...FAULTS.map(([,], i) => `fault-${i + 1}`), 'healthy'];
    const facts = Object.fromEntries(hosts.map(host => [host, { hostname: host, cpus: 32, load1: 4, totalRamMb: 384 * 1024, freeRamMb: 360 * 1024 }]));
    const launched: string[] = [];
    const d: ConductorDeps = {
      runId: 'NO-ERROR-HOLDS-THE-SYSTEM', dir, now: new Date(clock), policy,
      ports: {
        boards: () => [], throughput: () => [], boardList: () => [], boardSet: () => {}, brain: () => null,
        pregateStart: () => ({ ok: true }), pregatePoll: () => ({ ready: true }), prReady: () => true,
        mail: () => true, prView: (pr: number) => ({ state: 'OPEN', isDraft: false, head: head(pr) }),
        hosts: admittedWorkers(hosts, Object.fromEntries(hosts.map(host => [host, 0.125]))),
        preemptible: () => false,
        batchHost: (host: string) => facts[host]!,
        accountPin: () => ({ account: null, why: 'sim' }),
        readBatch: (batch: string) => ({ id: batch, host: batch, status: 'failed' }),
        launch: (host: string) => { launched.push(host); return { ok: true, detail: 'simulated launch' }; },
      } as any,
    };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
    const goals: Record<string, GoalRow> = {};
    FAULTS.forEach(([kind, reason], i) => {
      const pr = 91001 + i;
      goals[`FAULT-${kind}`] = {
        id: `FAULT-${kind}`, version: '0.4.31', kind: 'code', world: 'fleet', priority: 'P0', title: `${kind} fault`, done: 'green',
        route: 'goal', why: reason, status: 'autopsy', attempts: 0, at: new Date(clock).toISOString(), triedHosts: [],
        batch: `fault-${i + 1}`, host: `fault-${i + 1}`, pr, head: head(pr), summary: `${pr}-1: ${reason}`,
      } as GoalRow;
    });
    goals.HEALTHY = {
      id: 'HEALTHY', version: '0.4.31', kind: 'code', world: 'fleet', priority: 'P1', title: 'healthy job', done: 'green',
      route: 'goal', why: 'independent work', status: 'verified', attempts: 0, at: new Date(clock).toISOString(), triedHosts: [],
      batch: 'healthy', host: 'healthy',
    } as GoalRow;
    saveLedger(d, { ...readLedger(d), goals });

    for (const id of Object.keys(goals).filter(id => id !== 'HEALTHY')) nodeAutopsy({ ...d, input: { command: 'autopsy', vars: { goalId: id } } } as typeof d);
    const afterFaults = readLedger(d);
    const held = Object.entries(afterFaults.hostHolds ?? {}).filter(([host, hold]: [string, any]) => hold.until && host.startsWith('fault-'));
    const bounded = held.length === 7 && held.every(([, hold]: [string, any]) => new Date(hold.until).getTime() > clock);

    nodePlace(d);
    const afterPlacement = readLedger(d);
    const continued = Object.entries(afterPlacement.goals).filter(([id]) => id.startsWith('FAULT-')).every(([, goal]: [string, any]) => goal.status !== 'failed') && afterPlacement.goals.HEALTHY?.status !== 'failed';
    const isolated = held.every(([host]) => host.startsWith('fault-')) && !afterFaults.hostHolds?.healthy;

    const repairRequests = FAULTS.map(([,], i) => ({ pr: 91001 + i, head: head(91001 + i), by: 'OP', why: FAULTS[i]![1] }));
    const repairResults = await repairAgainManyDoor(d, repairRequests, seatState, 5_000);
    const repairLedger = readLedger(d);
    const repairGoalIds = Object.keys(repairLedger.goals).filter(id => id.startsWith('LAND-REPAIR-'));
    const repairs = repairResults.length === 7 && repairResults.every(r => r.outcome === 'routed') && repairGoalIds.length === 7;

    clock += (policy.infraFailure.hostCooldownMin + 1) * 60_000;
    (d as any).now = new Date(clock);
    launched.length = 0;
    nodePlace(d);
    const released = held.every(([, hold]: [string, any]) => clock > new Date(hold.until).getTime());
    const allChecks = [
      { line: 'C1/failures', ok: held.length === 7 },
      { line: 'C1/continue', ok: continued && isolated },
      { line: 'C1/bounded-release', ok: bounded && released },
      { line: 'C1/repair-goals', ok: repairs },
      { line: 'U1/seat-state-hold-count', ok: held.length === 7 },
    ];
    const evidence = { faults: FAULTS.map(([kind]) => kind), held: held.length, continued, isolated, released, repairs, repairResults, repairGoals: repairGoalIds, checks: allChecks };
    recorder.event('supervisors.no-error-holds', evidence);
    return allChecks.every(check => check.ok)
      ? { ok: true }
      : simWorldFailure(`NO-ERROR-HOLDS-THE-SYSTEM: a supervisor hold escaped its scope or repair contract ${JSON.stringify(evidence)}`, JSON.stringify(evidence));
  },
}, {
  id: 'NO-ERROR-HOLDS-THE-SYSTEM', title: 'Malformed hold policy retains safeguards',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'holds');
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'graphs/policies/land-holds-unreadable.yaml'), 'paths:\n  - cls: money\n    re: billing\n  - cls: customer\n    re: 42\n');
    writeFileSync(holdsPath(root), '{ broken');
    const prior = process.env.ELANOUS_RUNTIME_ROOT;
    process.env.ELANOUS_RUNTIME_ROOT = root;
    try {
      const holds = readHolds(root);
      const decision = (number: number, file: string) => vetoFor({ org: {}, judHold: () => null }, holds,
        { number, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'synthetic', author: 'test', files: [file] } as PrInfo);
      const customer = decision(1, 'apps/desktop/installer.ts');
      const ordinary = decision(2, 'src/ordinary.ts');
      if (!customer?.includes('customer:') || ordinary !== null) return simWorldFailure(`expected customer hold and ordinary PR free; observed ${customer} / ${ordinary}`);
      return { ok: true };
    } finally {
      if (prior === undefined) delete process.env.ELANOUS_RUNTIME_ROOT; else process.env.ELANOUS_RUNTIME_ROOT = prior;
    }
  },
}];
