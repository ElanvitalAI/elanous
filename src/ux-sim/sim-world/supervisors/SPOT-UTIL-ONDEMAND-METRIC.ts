import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveDeps, loadFleet, loadSpotPolicy, runSpotNode, saveFleet, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { REPO_ROOT } from '../../elan-sim/policy.js';
import { loadDirectiveLedger, sweepDirectives } from '../../elan-sim/sweep/directives.js';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import type { JevAsk } from '../../../res-graphs/vm-autoscale.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = REPO_ROOT;
type Graph = {
  entry_node: string;
  terminal_nodes: string[];
  nodes: { node_id: string; recipe?: string; max_visits: number }[];
  edges: { from: string; map: Record<string, string> }[];
};
const graphOf = (name: string): Graph => readGraphFile(join(REPO, 'graphs/triggers', `${name}.yaml`)) as Graph;

const jevFollowsRule: JevAsk = async (state) => ({
  ok: true,
  probabilities: { [(state as { rule: { choice: string } }).rule.choice]: 0.9, keep: 0.1 },
  threshold: 0.7,
  model: 'sim',
});

interface FleetSpotStatusFile {
  at: number;
  activeSpots: number | null;
  busySpots: number | null;
  parkingSpots: number | null;
  spotDailyUtilization: number | null;
  activeUtilization: number | null;
  idleOverLimitCount: number | null;
  unjustifiedOnDemandHours: number | null;
  unjustifiedOnDemandHosts: string[];
}

function writeJsonAt(path: string, data: unknown, at: Date): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data));
  utimesSync(path, at, at);
}

function writeJsonlAt(path: string, rows: readonly unknown[], at: Date): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  utimesSync(path, at, at);
}

async function runGraph(name: string, d: SpotDeps): Promise<string> {
  const g = graphOf(name);
  let cur = g.entry_node;
  const path: string[] = [];
  while (!g.terminal_nodes.includes(cur)) {
    const def = g.nodes.find(n => n.node_id === cur);
    if (!def?.recipe) throw new Error(`${name}: node ${cur} has no recipe`);
    const out = await runSpotNode(def.recipe.replace(/^cmd:res-spot-/, ''), d, path);
    path.push(`${cur}:${out.outcome}`);
    const edge = g.edges.find(e => e.from === cur);
    const next = edge?.map[out.outcome];
    if (!next) throw new Error(`${name}: no edge from ${cur} on ${out.outcome}`);
    cur = next;
  }
  return cur;
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = ctx.universeRoot;
  const resRoot = join(stateRoot, 'RES', 'graph-state');
  const now = new Date('2026-12-23T03:00:00Z');
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();

  const policy = loadSpotPolicy(undefined, stateRoot);
  const spotOffer = policy.offers.find(o => o.market === 'spot');
  ok(spotOffer, 'spot offer must exist in policy');

  // Synthesize U1: 10 spot workers — 3 busy, 6 idle > idle_min (30m), 1 with termination notice (E1: parking).
  const idleOverMin = policy.fleet.idleMin + 5;
  const workers: SpotWorker[] = [];
  const load: Record<string, number> = {};
  const desk: Record<string, number> = {};
  const onboardEvents: { ts: string; kind: string; host: string }[] = [];
  const batches: Record<string, { host: string; market: string; goals: string[]; at: string; state: string }> = {};

  for (let i = 1; i <= 10; i++) {
    const host = `spot-${i}`;
    const isBusy = i <= 3;
    const isParking = i === 10;
    workers.push({
      ...spotOffer,
      offerId: spotOffer.id,
      host,
      instanceId: `i-sim-${i}`,
      publicIp: null,
      tailnetIp: null,
      state: isParking ? 'draining' : 'ready',
      launchedAt: ago(120),
      stateAt: ago(110),
      hourlyUsd: 0.25,
      ...(isParking
        ? {
            notice: {
              schema: 1 as const,
              host,
              reason: 'spot-preempt' as const,
              source: 'aws-imds',
              noticeAt: ago(1),
              goneBy: new Date(now.getTime() + 120_000).toISOString(),
              provider: spotOffer.provider,
              writer: 'guardian.spot-watch' as const,
            },
          }
        : isBusy ? {} : { idleSince: ago(idleOverMin) }),
    });
    load[host] = isBusy ? 1.5 : 0;
    if (isBusy) {
      desk[host] = 1;
      batches[`batch-${i}`] = { host, market: 'spot', goals: [`g-${i}`], at: ago(60), state: 'placed' };
    }
    onboardEvents.push({ ts: ago(110), kind: 'onboard', host });
  }

  saveFleet({ root: resRoot, now }, { workers, preemptions: [], lastLaunchAt: ago(120) });
  writeJsonAt(join(resRoot, 'spot-workers', 'facts.json'), {
    at: now.toISOString(), load, desk, leases: [], monthSpendUsd: 0,
  }, now);
  writeJsonlAt(join(resRoot, 'spot-workers', 'events.jsonl'), onboardEvents, now);
  writeJsonAt(join(stateRoot, 'loop-agents', 'fleet-conductor', 'ledger.json'), {
    goals: { 'g-1': { status: 'routed', kind: 'implement', at: ago(60) } },
    batches,
  }, now);
  writeJsonlAt(join(stateRoot, 'loop-agents', 'fleet-conductor', 'events.jsonl'), [
    { ts: ago(60), kind: 'placed', goals: ['g-1', 'g-2', 'g-3'] },
  ], now);

  // Synthesize U1: 1 unjustified always-on on-demand VM running for 2h, plus 1 justified and 1 exempt service VM.
  const worldPath = resourceLedgerPath(stateRoot);
  const evidence = {
    workKind: 'landing',
    spotUnfitReason: 'Measured restart recovery exceeded landing deadline',
    reviewDate: '2026-12-25',
  };
  recordWorldEvents([
    { event: 'world-actor', at: ago(120), by: 'RES', actor: { id: 'vm:od-unjustified', host: 'od-unjustified', kind: 'vm', mode: 'owner', registered: true, wake: 'always', meta: { paid: true } } },
    { event: 'world-actor', at: ago(120), by: 'RES', actor: { id: 'vm:od-justified', host: 'od-justified', kind: 'vm', mode: 'owner', registered: true, wake: 'always', meta: { paid: true, justification: evidence } } },
    { event: 'world-actor', at: ago(120), by: 'RES', actor: { id: 'vm:service-1', host: 'service-1', kind: 'vm', mode: 'owner', registered: true, wake: 'always', meta: { kind: 'service' } } },
  ], worldPath);
  writeJsonAt(join(resRoot, 'vm-roster', 'snapshot.json'), {
    ts: now.toISOString(),
    vms: [{ host: 'od-unjustified', status: 'running', inMap: true, protect: false }],
  }, now);

  const deps = liveDeps({ input: { vars: { stateRoot, seatState: stateRoot } } });
  const retiredHosts: string[] = [];
  Object.assign(deps, {
    root: resRoot,
    stateRoot,
    seatState: stateRoot,
    worldLedgerPath: worldPath,
    now,
    jev: jevFollowsRule,
    lifecycleIdle: undefined,
    readiness: undefined,
    removeTailnet: undefined,
    post: () => true,
    stageSlots: () => null,
    deskRows: () => [],
    deskJobs: () => [],
    deskRunning: () => ({}),
    placedBatches: () => Object.fromEntries([1, 2, 3].map(i => [`spot-${i}`, 1])),
    leases: () => [],
    runRateUsd: () => 1.5,
    hqPaid: () => 0,
    worldHosts: () => workers.map(w => w.host),
    rosterSampleMin: () => 5,
    spot: (action: string, host: string) => {
      if (action === 'terminate') retiredHosts.push(host);
      return { status: 0, stdout: '{}', stderr: '' };
    },
    res: (action: string, host: string) => {
      if (action === 'signal') {
        const busy = ['spot-1', 'spot-2', 'spot-3'].includes(host);
        return { status: 0, stdout: `${busy ? '3.0' : '0.0'}\n2\nhand-work ${busy ? 1 : 0}\n`, stderr: '' };
      }
      return { status: 0, stdout: '{}', stderr: '' };
    },
    spotAsync: async (action: string, host: string) => {
      if (action === 'terminate') retiredHosts.push(host);
      return { status: 0, stdout: '{}', stderr: '' };
    },
    resAsync: async (action: string, host: string) => {
      if (action === 'signal') {
        const busy = ['spot-1', 'spot-2', 'spot-3'].includes(host);
        return { status: 0, stdout: `${busy ? '3.0' : '0.0'}\n2\nhand-work ${busy ? 1 : 0}\n`, stderr: '' };
      }
      return { status: 0, stdout: '{}', stderr: '' };
    },
  });

  // 1. Run guardian-spot-status first to measure initial KPIs.
  equal(await runGraph('guardian-spot-status', deps), 'done');
  const kpiFile = join(stateRoot, 'fleet-spot-kpi', 'status.json');
  ok(existsSync(kpiFile), 'fleet-spot-kpi/status.json must be written by product code');
  const initialKpi = JSON.parse(readFileSync(kpiFile, 'utf8')) as FleetSpotStatusFile;
  ctx.recorder.event('initial-kpi', { ...initialKpi });

  // E1: spot-10 with termination notice is counted as parking, not active or idleOverLimitCount.
  equal(initialKpi.parkingSpots, 1, 'termination-noticed spot must be counted as parking');
  equal(initialKpi.activeSpots, 9, '9 active (non-parking) spots');
  equal(initialKpi.busySpots, 3, '3 busy spots');
  equal(initialKpi.idleOverLimitCount, 6, '6 idle > 30m spots');
  ok(typeof initialKpi.spotDailyUtilization === 'number' && initialKpi.spotDailyUtilization > 0 && initialKpi.spotDailyUtilization < 1,
    `spotDailyUtilization must be measured in (0,1), got ${initialKpi.spotDailyUtilization}`);
  equal(initialKpi.unjustifiedOnDemandHours, 2, '1 unjustified on-demand VM running 2h');
  deepStrictEqual(initialKpi.unjustifiedOnDemandHosts, ['od-unjustified']);

  // 2. C1 + C2: Run guardian-spot-workers graph ticks until idle > 30m spots are retired.
  const maxTicks = Math.ceil(6 / policy.fleet.retireStepMax) + 1;
  for (let tick = 0; tick < maxTicks; tick++) {
    equal(await runGraph('guardian-spot-workers', deps), 'done');
  }

  const afterKpi = JSON.parse(readFileSync(kpiFile, 'utf8')) as FleetSpotStatusFile;
  ctx.recorder.event('after-retire-kpi', { ...afterKpi });
  equal(afterKpi.idleOverLimitCount, 0, 'guardian must retire all idle > 30m spots above busy/floor');
  equal(retiredHosts.length, 6, 'all 6 idle > 30m spots must be terminated');
  const fleetAfter = loadFleet(resRoot);
  equal(fleetAfter.workers.find(w => w.host === 'spot-10')?.state, 'draining', 'parking spot remains draining/parking');

  // C2: Re-review row written in world ledger when unjustified on-demand hours > 0.
  const reviews = readResourceLedger(worldPath)
    .map(r => r as { event: string; host?: string; decision?: string })
    .filter(r => r.event === 'world-on-demand-review');
  ok(reviews.some(r => r.host === 'od-unjustified' && r.decision === 'drain-proposal'),
    'unjustified always-on on-demand must receive a drain-proposal review row');
  ok(reviews.some(r => r.host === 'od-justified' && r.decision === 'keep'),
    'justified always-on on-demand must receive keep');
  ok(!reviews.some(r => r.host === 'service-1'), 'service VM is exempt from on-demand review');

  // 3. Directive conformance ledger: both rows settled and check detects breach when unjustified > 0, clears when 0.
  const ledgerRows = loadDirectiveLedger(REPO);
  for (const id of ['memory:spot-guardian-forecast-owns-all-1211', '18584']) {
    const row = ledgerRows.find(r => r.id === id);
    ok(row, `directive ${id} must exist`);
    equal(row.status, 'settled', `directive ${id} must be settled`);
    deepStrictEqual(row.hole, []);
  }
  const sweepBreach = sweepDirectives(loadSweepPolicy(), { stateRoot, repoRoot: REPO });
  ok(sweepBreach.findings.some(f => f.subject === '18584'), 'unjustifiedOnDemandHours > 0 must breach directive 18584');
  ok(!sweepBreach.findings.some(f => f.subject === 'memory:spot-guardian-forecast-owns-all-1211'),
    'idleOverLimitCount === 0 must not breach memory:spot-guardian-forecast-owns-all-1211');

  // Add justification to od-unjustified -> unjustifiedOnDemandHours becomes 0 -> directive 18584 clears.
  recordWorldEvents([{
    event: 'world-actor', at: now.toISOString(), by: 'RES',
    actor: { id: 'vm:od-unjustified', host: 'od-unjustified', kind: 'vm', mode: 'owner', registered: true, wake: 'always', meta: { paid: true, justification: evidence } },
  }], worldPath);
  equal(await runGraph('guardian-spot-status', deps), 'done');
  const clearedKpi = JSON.parse(readFileSync(kpiFile, 'utf8')) as FleetSpotStatusFile;
  equal(clearedKpi.unjustifiedOnDemandHours, 0, 'justified on-demand VM yields 0 unjustified hours');
  const sweepClear = sweepDirectives(loadSweepPolicy(), { stateRoot, repoRoot: REPO });
  ok(!sweepClear.findings.some(f => f.subject === '18584'), 'directive 18584 must clear when unjustifiedOnDemandHours === 0');

  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'SPOT-UTIL-ONDEMAND-METRIC',
  title: 'Spot daily utilization, idle >30m retirement, parking count, and unjustified on-demand hours KPI',
  run,
}];
