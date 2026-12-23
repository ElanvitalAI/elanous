// SPOT-WATCH-RECLAIM-TIME-3 — Guardian scene drivers through real exported reclaim & guard entrypoints (`runSpotNode`).
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  emptyFleet,
  loadFleet,
  loadSpotPolicy,
  massHold,
  runSpotNode,
  saveFleet,
  spotPolicyPath,
  type SpotDeps,
  type SpotPolicy,
  type SpotWorker,
} from '../../../res-graphs/spot-workers.js';

export type SpotNodeOut = Awaited<ReturnType<typeof runSpotNode>>;
import type { JevAsk } from '../../../res-graphs/vm-autoscale.js';

export interface SyntheticReclaimWorkerSpec {
  readonly host: string;
  readonly offerId: string;
  readonly zone: string;
  readonly provider?: 'aws' | 'gcp';
  readonly type?: string;
  readonly launchedAt?: string;
  readonly noticePayload?: Record<string, unknown>;
  readonly cloudPayload?: Record<string, unknown>;
}

export interface ReclaimUniversePaths {
  readonly baseDir: string;
  readonly policyFile: string;
  readonly policy: SpotPolicy;
  readonly seatState: string;
  readonly root: string;
}

export interface LaunchCheckResult {
  readonly checkAt: string;
  readonly factsOut: SpotNodeOut;
  readonly guardOut: SpotNodeOut;
  readonly decideOut: SpotNodeOut;
  readonly launchOut: SpotNodeOut;
  readonly holdBeforeLaunch: string | null;
  readonly launchedOffers: readonly { readonly host: string; readonly offerId: string; readonly market: string }[];
  readonly skippedSpotReasons: readonly string[];
}

export interface ReclaimCycleResult {
  readonly universe: ReclaimUniversePaths;
  readonly observedAt: string;
  readonly watchOut: SpotNodeOut;
  readonly preemptions: readonly {
    readonly host: string;
    readonly t: string | null;
    readonly at: string | null;
    readonly seenAt: string | null;
    readonly source: string;
    readonly timeSource: string | null;
  }[];
  readonly checks: readonly LaunchCheckResult[];
}

const DEFAULT_LAUNCHED_AT = '2026-12-08T12:00:00.000Z';

const jevFollowsRule: JevAsk = async (state) => ({
  ok: true,
  probabilities: { [(state as { rule: { choice: string } }).rule.choice]: 0.9, keep: 0.1 },
  threshold: 0.7,
  model: 'sim',
});

function writeJson(filePath: string, value: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function defaultRatesTsv(): string {
  return [
    'vm\tm7g.2xlarge\tap-northeast-2\tlinux\t0.40',
    'vm\tr7g.2xlarge\tap-northeast-2\tlinux\t0.50',
    'vm\tm8g.2xlarge\tap-northeast-2\tlinux\t0.45',
    'vm\tc8g.2xlarge\tap-northeast-2\tlinux\t0.38',
    'vm\tr8g.2xlarge\tap-northeast-2\tlinux\t0.56848',
    'vm\tc2d-standard-16\tasia-northeast3\tlinux\t0.65',
  ].join('\n') + '\n';
}

/**
 * Creates an isolated temporary-config test universe under `baseDir`, copying the
 * canonical YAML policy (`graphs/policies/guardian-spot-workers.yaml`) and its modules verbatim
 * so all thresholds come directly from policy without touching live state.
 */
export function createIsolatedSpotUniverse(baseDir: string): ReclaimUniversePaths {
  const absBase = resolve(baseDir);
  const policyFile = join(absBase, 'config', 'guardian-spot-workers.yaml');
  mkdirSync(dirname(policyFile), { recursive: true });
  const source = spotPolicyPath();
  copyFileSync(source, policyFile);
  cpSync(join(dirname(source), 'guardian-spot-workers'), join(dirname(policyFile), 'guardian-spot-workers'), { recursive: true });
  const loaded = loadSpotPolicy(policyFile);
  // These scenes ask when an AWS hold ends, so no provider goes first here (spot.first has its own scene, SPOT-X86-MORE-KINDS).
  const policy = { ...loaded, spot: { ...loaded.spot, first: null } };
  const seatState = join(absBase, 'seat');
  const root = join(seatState, 'RES', 'graph-state');
  mkdirSync(join(root, 'spot-workers'), { recursive: true });
  return { baseDir: absBase, policyFile, policy, seatState, root };
}

function makeReadyWorker(spec: SyntheticReclaimWorkerSpec): SpotWorker {
  const launchedAt = spec.launchedAt ?? DEFAULT_LAUNCHED_AT;
  return {
    host: spec.host,
    offerId: spec.offerId,
    provider: spec.provider ?? 'aws',
    market: 'spot',
    region: spec.provider === 'gcp' ? 'asia-northeast3' : 'ap-northeast-2',
    zone: spec.zone,
    type: spec.type ?? 'r8g.2xlarge',
    instanceId: `i-${spec.host}`,
    publicIp: '203.0.113.10',
    tailnetIp: '100.64.0.10',
    hourlyUsd: 0.213,
    state: 'ready',
    launchedAt,
    stateAt: launchedAt,
  };
}

function buildSpotDeps(opts: {
  universe: ReclaimUniversePaths;
  now: Date;
  workersByHost: ReadonlyMap<string, SyntheticReclaimWorkerSpec>;
  preferredOfferId?: string;
  spotPriceUsd?: number;
}): SpotDeps {
  const { universe, now, workersByHost } = opts;
  const spotPriceUsd = opts.spotPriceUsd ?? 0.20;
  let seq = 0;

  const spotActuator = (step: string, host: string, args: Record<string, unknown> | null) => {
    const offerId = String(args?.id ?? '-');
    const ok = (payload: unknown) => ({ status: 0, stdout: `${JSON.stringify(payload)}\n`, stderr: '' });
    switch (step) {
      case 'notice': {
        const spec = workersByHost.get(host);
        return spec?.noticePayload ? ok(spec.noticePayload) : { status: 1, stdout: '', stderr: 'no notice' };
      }
      case 'cloud': {
        const spec = workersByHost.get(host);
        return spec?.cloudPayload ? ok(spec.cloudPayload) : { status: 1, stdout: '', stderr: 'no cloud payload' };
      }
      case 'price':
        return ok({ usd: spotPriceUsd });
      case 'score':
        return ok({ score: offerId === (opts.preferredOfferId ?? 'aws-spot-r8g-2xl-c') ? 9 : 4 });
      case 'quota':
        return ok({ pool: 'sim-pool', available: 64, units: 8 });
      case 'launch':
        return ok({ instanceId: `i-${host}`, publicIp: '203.0.113.20', zone: String(args?.zone ?? 'z'), type: String(args?.type ?? 't'), market: String(args?.market ?? 'spot') });
      default:
        return { status: 1, stdout: '', stderr: `unsupported step ${step}` };
    }
  };

  return {
    now,
    root: universe.root,
    seatState: universe.seatState,
    policy: universe.policy,
    spot: spotActuator,
    spotAsync: async (step, host, args) => spotActuator(step, host, args),
    res: (step) => (step === 'signal' ? { status: 0, stdout: '1.0 1.0 1.0 1/200 1\n8\n', stderr: '' } : { status: 0, stdout: 'ok\n', stderr: '' }),
    resAsync: async (step) => (step === 'signal' ? { status: 0, stdout: '1.0 1.0 1.0 1/200 1\n8\n', stderr: '' } : { status: 0, stdout: 'ok\n', stderr: '' }),
    jev: jevFollowsRule,
    meter: () => {},
    incident: { raise: () => 'incident-sim' },
    facts: { register: () => {}, retire: () => {} },
    ratesTsv: defaultRatesTsv,
    rosterSampleMin: () => 10,
    runRateUsd: () => 1.0,
    hqPaid: () => false,
    stageSlots: () => ({ stages: { test: { cap: 6, blocked: 'host-room', kpi: { waitPerSlot: 6 } } } }),
    gateMinutes: () => 2,
    leases: () => [],
    newHost: (offer) => `spot-sim-${offer.provider}-${++seq}`,
  };
}

/**
 * Drives the real `runSpotNode('watch', ...)` handler on synthetic reclaim events and then runs
 * `runSpotNode('facts' -> 'guard' -> 'decide' -> 'launch', ...)` at each `checkTimes` timestamp.
 */
export async function driveSpotReclaimLifecycle(opts: {
  universeDir: string;
  observedAt: string;
  workers: readonly SyntheticReclaimWorkerSpec[];
  checkTimes: readonly string[];
  preferredOfferId?: string;
}): Promise<ReclaimCycleResult> {
  const universe = createIsolatedSpotUniverse(opts.universeDir);
  const observedDate = new Date(opts.observedAt);
  const workersByHost = new Map(opts.workers.map((w) => [w.host, w]));

  saveFleet(
    { root: universe.root, now: observedDate },
    {
      ...emptyFleet(),
      workers: opts.workers.map(makeReadyWorker),
    },
  );

  const watchOut = await runSpotNode(
    'watch',
    buildSpotDeps({
      universe,
      now: observedDate,
      workersByHost,
      preferredOfferId: opts.preferredOfferId,
    }),
  );

  const baseFleetAfterWatch = loadFleet(universe.root);
  const preemptions = baseFleetAfterWatch.preemptions
    .map((p) => ({
      host: p.host,
      t: p.t ?? null,
      at: p.at ?? null,
      seenAt: p.seenAt ?? null,
      source: p.source,
      timeSource: p.timeSource ?? null,
    }))
    .sort((a, b) => a.host.localeCompare(b.host));

  const checks: LaunchCheckResult[] = [];
  for (const checkAtIso of opts.checkTimes) {
    // Restore the post-watch fleet state before each checkAt so earlier checkTimes do not mutate later windows.
    const checkDate = new Date(checkAtIso);
    writeJson(join(universe.root, 'spot-workers', 'fleet.json'), baseFleetAfterWatch);
    const fleetBeforeCheck = loadFleet(universe.root);
    const holdBeforeLaunch = massHold(fleetBeforeCheck, universe.policy, checkDate);

    // Ensure autoscale pressure matches check time inside the isolated universe.
    writeJson(join(universe.root, universe.policy.launchWhen.autoscaleDir, 'candidates.json'), {
      ts: checkAtIso,
      candidates: [],
      pressure: { on: true, sustained: true, why: 'test demand waiting' },
    });

    const eventsPath = join(universe.root, 'spot-workers', 'events.jsonl');
    const prevEventLines = existsSync(eventsPath)
      ? readFileSync(eventsPath, 'utf8').trim().split('\n').filter(Boolean).length
      : 0;

    const deps = buildSpotDeps({
      universe,
      now: checkDate,
      workersByHost,
      preferredOfferId: opts.preferredOfferId,
    });

    const factsOut = await runSpotNode('facts', deps);
    const guardOut = await runSpotNode('guard', deps);
    const decideOut = await runSpotNode('decide', deps);
    const preLaunchHosts = new Set(loadFleet(universe.root).workers.map((w) => w.host));
    const launchOut = await runSpotNode('launch', deps);
    const postLaunchWorkers = loadFleet(universe.root).workers;
    const launchedOffers = postLaunchWorkers
      .filter((w) => !preLaunchHosts.has(w.host) && w.state === 'joining')
      .map((w) => ({ host: w.host, offerId: w.offerId, market: w.market }));

    const allEventLines = existsSync(eventsPath)
      ? readFileSync(eventsPath, 'utf8').trim().split('\n').filter(Boolean)
      : [];
    const skippedSpotReasons = allEventLines
      .slice(prevEventLines)
      .map((line) => JSON.parse(line) as { kind?: string; why?: string; id?: string })
      .filter((ev) => ev.kind === 'offer-skip' && ev.why && ev.why.startsWith('mass preemption'))
      .map((ev) => `${ev.id ?? '?'}:${ev.why}`);

    checks.push({
      checkAt: checkAtIso,
      factsOut,
      guardOut,
      decideOut,
      launchOut,
      holdBeforeLaunch,
      launchedOffers,
      skippedSpotReasons,
    });
  }

  return {
    universe,
    observedAt: opts.observedAt,
    watchOut,
    preemptions,
    checks,
  };
}
