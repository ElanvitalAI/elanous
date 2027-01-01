import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { handsModelsFrom, loadHandSpawnPolicy } from '../../../kit/hand-spawn/index.js';
import { spawnHand, stopHand, type PaneRow, type SpawnDeps, type WorkRow } from '../../../kit/hand-spawn/live.js';
import { emptyFleet, loadSpotPolicy, runSpotNode, saveFleet, type SpotFacts, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const FED_BASE = `version: 1
root: ~/sim-hq
hosts:
  sim-host-a:
    ssh: sim-host-a
  sim-host-b:
    ssh: sim-host-b
seats:
  HAND-L1:
    runtime: codex
    model: ${catalogRouteModelId('luna')}
    host: sim-host-b
spaces:
  HND:
    seats:
      - HAND-L1
`;

export function buildHandWorld() {
  const live = loadHandSpawnPolicy();
  const policy = {
    ...live,
    models: { ...live.models, luna: { ...live.models.luna!, runtimes: ['eln', 'codex'] as const } },
  };
  const hands = handsModelsFrom({
    models: { luna: { provider: 'openai-codex', model: catalogRouteModelId('luna') } },
  });
  const codexOk = {
    bin: true,
    version: 'codex-cli 0.173.0',
    accounts: { team: { home: true, tokens: true, apiKey: false }, default: { home: true, tokens: true, apiKey: false } },
  };
  const probeOut = `HANDSPAWN-PROBE ${JSON.stringify({
    platform: 'darwin',
    home: '/Users/sim',
    cores: 18,
    memMb: 131072,
    eln: true,
    shellKeyEnv: [],
    codex: codexOk,
  })}\n`;

  let reg: Array<{ address: string; host?: string; target?: string; runtime?: string; optIn?: boolean; aliases?: string[] }> = [
    { address: 'HAND-L1', host: 'sim-host-b', target: 'els:w9/t9/p9', runtime: 'codex', optIn: false },
  ];
  let fed = FED_BASE;
  let clock = 1_000_000;
  let started = 0;
  let releaseOutcome = 'release exit 2';
  let ledgerUnreadable = false;
  const closed: string[] = [];
  const releaseCalls: string[] = [];

  const deps: SpawnDeps = {
    elsTarget: () => true,
    run(argv, stdin) {
      if (argv[0] === 'ssh' && argv.includes('bash') && stdin?.includes('HANDSPAWN-PROBE')) return { status: 0, stdout: probeOut, stderr: '' };
      if (argv[0] === 'ssh' && argv.includes('bash') && stdin?.includes('HANDSPAWN-PREP-OK')) return { status: 0, stdout: 'HANDSPAWN-PREP-OK\n', stderr: '' };
      if (argv[0] === 'ssh' && argv.includes('cat')) return { status: 0, stdout: 'ok 1796194305\n', stderr: '' };
      if (argv[1] === 'new') { started = clock; return { status: 0, stdout: '{"address":"sim-host-a:w1/t2/p3","pane":"p3"}\n', stderr: '' }; }
      if (argv[1] === 'pane' && argv[2] === 'close') { closed.push(argv[3]!); return { status: 0, stdout: '', stderr: '' }; }
      if (argv[1] === 'do') return { status: 0, stdout: '', stderr: '' };
      return { status: 127, stdout: '', stderr: `unexpected ${argv.join(' ')}` };
    },
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
    log: () => {},
    elsBin: '/x/els',
    elnBin: '/x/eln',
    hqSsh: () => 'sim-hq',
    gateDomain: () => undefined,
    hqSeatsRoot: () => '/Users/sim/sim-hq/seats',
    registry: {
      rows: () => reg,
      bind: (seat, host, target, runtime, optIn) => {
        reg = [...reg.filter((r) => r.address !== seat), { address: seat, host, target, ...(runtime ? { runtime } : {}), optIn }];
      },
      remove: (seat) => { reg = reg.filter((r) => r.address !== seat); },
    },
    federation: {
      read: () => fed,
      write: (t) => { fed = t; },
      lint: async () => [],
    },
    panes: async (): Promise<readonly PaneRow[] | null> => [],
    readScreen: async () => '› ready',
    screenClass: () => null,
    workEvents: (sinceMs): WorkRow[] => {
      if (ledgerUnreadable) throw new Error('synthetic ledger read failure');
      return started && clock >= started + 20_000
        ? [{ ts: new Date(started + 5).toISOString(), seat: 'HAND-L2', cell: 'CELL-A', event: 'claimed' }].filter((row) => Date.parse(row.ts) >= sinceMs)
        : [];
    },
    paceById: () => ({ 'openai-codex:team': { pace: 0.4, state: 'even' } }),
    codexAccountOrder: () => ['team', 'default'],
    releaseCell: async (seat, cell) => {
      releaseCalls.push(`${seat}:${cell}`);
      return releaseOutcome;
    },
  };

  return {
    policy,
    hands,
    deps,
    closed,
    releaseCalls,
    reg: () => reg,
    fed: () => fed,
    setReleaseOutcome: (s: string) => { releaseOutcome = s; },
    advance: (ms: number) => { clock += ms; },
    setLedgerUnreadable: (value: boolean) => { ledgerUnreadable = value; },
    setPanesIdle: () => {
      deps.panes = async () => [{ address: 'sim-host-a:w1/t2/p3', host: 'sim-host-a', seat: 'HAND-L2', kind: 'eln', working: false }];
    },
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });

  // Part 1: stopHand keeps seat record and federation declaration on releaseCell failure, and retries until released.
  const hw = buildHandWorld();
  const spawned = await spawnHand({ host: 'sim-host-a', model: 'luna', claimWaitMin: 1 }, hw.policy, hw.hands, hw.deps, () => '', () => 'true');
  if (spawned.outcome !== 'spawned' || spawned.seat !== 'HAND-L2') return fail('spawn-precondition', spawned);

  hw.setPanesIdle();
  hw.setReleaseOutcome('release exit 2');
  const stopFail = await stopHand({ seat: 'HAND-L2' }, hw.policy, hw.deps);

  const fedAfterFail = parse(hw.fed()) as { seats: Record<string, unknown>; spaces: { HND: { seats: string[] } } };
  if (stopFail.outcome !== 'failed') {
    return fail('stop-marked-stopped-on-release-fail', { stopFail });
  }
  if (!hw.reg().some((r) => r.address === 'HAND-L2')) {
    return fail('registry-removed-on-release-fail', { reg: hw.reg() });
  }
  if (!('HAND-L2' in fedAfterFail.seats) || !fedAfterFail.spaces.HND.seats.includes('HAND-L2')) {
    return fail('federation-removed-on-release-fail', fedAfterFail);
  }
  if (hw.closed.length !== 0) {
    return fail('pane-closed-on-release-fail', hw.closed);
  }

  // An unreadable ledger must not be mistaken for an empty ledger.
  const fedBeforeUnreadable = hw.fed();
  hw.setLedgerUnreadable(true);
  let readFailed = false;
  try { await stopHand({ seat: 'HAND-L2' }, hw.policy, hw.deps); } catch { readFailed = true; }
  if (!readFailed || hw.closed.length || !hw.reg().some((r) => r.address === 'HAND-L2') || hw.fed() !== fedBeforeUnreadable) {
    return fail('ledger-read-failure-not-pinned', { readFailed, closed: hw.closed, reg: hw.reg() });
  }
  hw.setLedgerUnreadable(false);

  // The claim is still open even after it ages out of a seven-day query.
  hw.advance(8 * 24 * 3_600_000);
  hw.setReleaseOutcome('released');
  const stopRetry = await stopHand({ seat: 'HAND-L2' }, hw.policy, hw.deps);

  const fedAfterRetry = parse(hw.fed()) as { seats: Record<string, unknown>; spaces: { HND: { seats: string[] } } };
  if (stopRetry.outcome !== 'stopped' || hw.releaseCalls.length !== 2) {
    return fail('retry-did-not-release', { stopRetry, releaseCalls: hw.releaseCalls });
  }
  if (hw.reg().some((r) => r.address === 'HAND-L2') || 'HAND-L2' in fedAfterRetry.seats || hw.closed.join(',') !== 'sim-host-a:w1/t2/p3') {
    return fail('retry-did-not-clean-up', { reg: hw.reg(), fedAfterRetry, closed: hw.closed });
  }

  // Part 2: Spot worker whose hand-work count cannot be measured is not marked idle.
  const now = new Date('2026-12-22T08:43:56Z');
  const longAgo = '2026-12-22T05:52:14.000Z';
  const spotRoot = join(ctx.universeRoot, 'spot-unread');
  mkdirSync(spotRoot, { recursive: true });
  const world = spotWorld(spotRoot, { now, placedBatches: () => ({}), deskRunning: () => ({}) });
  try {
    const base = world.deps();
    mkdirSync(join(base.root, 'spot-workers'), { recursive: true });
    const offer = loadSpotPolicy().offers.find((o) => o.provider === 'aws' && o.market === 'spot')!;
    const worker: SpotWorker = {
      host: 'sim-spot-hand',
      offerId: offer.id,
      provider: 'aws',
      market: 'spot',
      region: offer.region,
      zone: offer.zone,
      type: offer.type,
      instanceId: 'i-sim-spot-hand',
      publicIp: null,
      tailnetIp: null,
      hourlyUsd: 0.13,
      state: 'ready',
      stage: 'test',
      roles: ['gate', 'test'],
      launchedAt: longAgo,
      stateAt: longAgo,
      readyAt: longAgo,
      firstWorkAt: longAgo,
    } as SpotWorker;
    saveFleet(base, { ...emptyFleet(), workers: [worker] });
    const d = {
      ...base,
      stateRoot: spotRoot,
      deskJobs: () => [],
      askOp: () => {},
      res: (...args: Parameters<typeof base.res>) => (
        args[0] === 'signal'
          ? { status: 0, stdout: '0.1 0.1 0.1 1/200 1\n8\n    3 sshd\n', stderr: '' }
          : base.res(...args)
      ),
    };
    await runSpotNode('facts', d);
    await runSpotNode('guard', d);
    const facts = JSON.parse(readFileSync(join(base.root, 'spot-workers', 'facts.json'), 'utf8')) as SpotFacts;
    const savedWorker = world.fleet().workers[0]!;
    if (!facts.handUnread?.includes('sim-spot-hand') || savedWorker.idleSince !== undefined) {
      return fail('spot-unread-marked-idle', { handUnread: facts.handUnread, idleSince: savedWorker.idleSince });
    }
  } finally {
    world.restoreEnv();
  }

  ctx.recorder.event('hand-stop-keeps-claim-on-fail', { releaseCalls: hw.releaseCalls.length, outcome: stopRetry.outcome });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'GOAL-LAND-REPAIR-51514-PROOF', title: 'An old open claim survives release and ledger failures', run },
  {
    id: 'HAND-STOP-KEEPS-CLAIM-ON-FAIL',
    title: 'Stopping a hand keeps its seat record and claim on release failure for retry, and unread hand counts are not treated as idle',
    run,
  },
];
