// SPOT-EDGE (guardian ⊕ conductor seam) — six spot edge cases over the REAL guardian spot-workers graph nodes
// (src/res-graphs/spot-workers.ts: nodeFacts · nodeGuard · nodeDecide · nodeRetire · nodeWatch · runDrill · guardSpot · massHold ·
// rankOffers) and the REAL fleet conductor (src/kit/fleet-conductor/graph-nodes.ts: nodePlace · nodeHarvest) over the shipped
// policies (graphs/policies/guardian-spot-workers.yaml · fleet-conductor.yaml). Stand-ins only at external boundaries: the clock,
// the cloud/ssh actuator (spotAsync · res), the world registry host list, the lease list, Jev (the LLM judge) and the remote
// batch/mission readers. Fake hosts only (spot-*). Live by default — no shadow mode.
//
//   SPOT-EDGE-D  same pool reclaimed twice inside 16 min → no global hold · the launch ranks the reclaimed zone last (cooloff);
//                two DIFFERENT pools in one zone → the mass-preemption hold.
//   SPOT-EDGE-J  relaunch storm after reclaims → the runaway cap (launches last hour > want + step_max) and the budget-pace cap.
//   SPOT-EDGE-K  a busy, working spot absent from the world registry (no lease) → must not be retired as a zombie.   [green since #45364 landed · was red on cc6059c89f9ce]
//   SPOT-EDGE-L  idle retire racing a conductor placement on the same host in the same tick.                         [gap]
//   SPOT-EDGE-N  ledger row missing: drill-retire of a host the fleet ledger does not hold · a retired row seen by watch/guard. [gap]
//   SPOT-EDGE-G  a long-lived hand session (mission path · agy/codex ACP) on a reclaimed spot → conversation ⊕ worktree takeover. [gap]
//
// A known gap is an expected red (worlds/expect/fleet/spot-edge-guardian.json) whose redReason is the literal reason below — the
// pack stays runnable (xfail) and the row turns promote-required the day the fix lands.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Lease } from '../../../res-graphs/burst.js';
import {
  emptyFleet, guardSpot, loadFleet, loadSpotPolicy, massHold, nodeWatch, rankOffers, runDrill, runSpotNode, saveFleet, preemptionTime,
  type SpotCandidate, type SpotDeps, type SpotFacts, type SpotFleet, type SpotPolicy, type SpotWorker,
} from '../../../res-graphs/spot-workers.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const SPOT_EDGE_GUARDIAN_GAPS = {
  K: 'a busy spot absent from the world registry with no lease is retired as a zombie while it works',
  L: 'the guardian retires an idle spot in the same tick the conductor places a batch on it — the batch is lost and placed again',
  N: 'drill-retire of a host absent from the fleet ledger reports ok with nothing terminated',
  G: 'a hand mission on a reclaimed spot is never taken over — held until lost_after_min, then placed again from scratch',
} as const;

const T0 = new Date('2026-12-11T15:00:00Z');
const at = (base: Date, min: number): Date => new Date(base.getTime() + min * 60_000);
const iso = (base: Date, min: number): string => at(base, min).toISOString();
const ok = (): SimWorldScenarioOutcome => ({ ok: true });
const gap = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(diff).slice(0, 2000) });
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(diff).slice(0, 2000) });

function worker(pol: SpotPolicy, host: string, offerId: string, launchedAt: string, extra: Partial<SpotWorker> = {}): SpotWorker {
  const o = pol.offers.find(x => x.id === offerId) ?? pol.offers[0]!;
  return { host, offerId: o.id, provider: o.provider, market: o.market, region: o.region, zone: o.zone, type: o.type, instanceId: `i-${host}`,
    publicIp: null, tailnetIp: null, hourlyUsd: o.maxHourlyUsd, state: 'ready', launchedAt, stateAt: launchedAt, ...extra };
}

/** Guardian deps over a temp root: only external boundaries stand in. */
function guardianDeps(root: string, now: Date, policy: SpotPolicy, o: {
  load?: Record<string, number>; leases?: Lease[]; worldHosts?: string[] | null; hqLocal?: boolean;
  spotAsync?: SpotDeps['spotAsync']; retired?: string[];
} = {}): SpotDeps {
  return {
    root, now, policy, seatState: join(root, 'seat-state'),
    res: (_s: string, host: string) => ({ status: 0, stdout: `${o.load?.[host] ?? 0} 0 0\n1\n`, stderr: '' }),
    spot: () => ({ status: 1, stdout: '', stderr: 'sim: no sync actuator' }),
    spotAsync: o.spotAsync ?? (async () => ({ status: 0, stdout: '{}', stderr: '' })),
    leases: () => o.leases ?? [],
    jev: async () => ({ ok: false, reason: 'sim: no judge' }),
    incident: null, meter: () => undefined, ratesTsv: () => '', rosterSampleMin: () => policy.launchWhen.maxFactAgeMin,
    worldHosts: () => (o.worldHosts === undefined ? null : o.worldHosts),
    hqPaid: () => (o.hqLocal ? false : null),
    facts: { register: () => undefined, retire: (h: string) => { o.retired?.push(h); } },
  } as unknown as SpotDeps;
}

function candidates(root: string): SpotCandidate[] {
  return (JSON.parse(readFileSync(join(root, 'spot-workers', 'candidates.json'), 'utf8')) as { candidates: SpotCandidate[] }).candidates;
}

function conductorGoal(id: string, now: Date, status: GoalRow['status'] = 'verified'): GoalRow {
  return { id, version: '0.4.12', kind: 'implement', world: 'fleet', priority: 'P0', title: `${id} title`, done: `${id} works`, route: 'goal', why: 'sim',
    status, attempts: 0, at: now.toISOString(), triedHosts: [], goal: `${id} brief`, brain: 'template' };
}

function conductorPorts(o: { hosts: () => string[]; preemptible: (h: string) => boolean; goingAway?: (h: string) => boolean;
  readBatch?: ConductorPorts['readBatch']; readMission?: ConductorPorts['readMission']; launches: Array<{ host: string; batch: string }> }): ConductorPorts {
  return {
    boards: () => ['0.4.12'], throughput: () => ({ lands: 5, target: 20 }), boardList: () => [], boardSet: () => true, brain: async () => null,
    hosts: (purpose: string) => (purpose === 'ta-launch' ? o.hosts() : []),
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (host: string, batch: string) => { o.launches.push({ host, batch }); return { ok: true, detail: 'launched' }; },
    readBatch: o.readBatch ?? (() => null), ...(o.readMission ? { readMission: o.readMission } : {}),
    pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => true, mail: () => false,
    preemptible: o.preemptible, goingAway: o.goingAway ?? (() => false),
  } as unknown as ConductorPorts;
}

// ── ⓓ same-zone reclaims ──────────────────────────────────────────────────────────────────────────────────────────────
async function sceneD(root: string, seed: number) {
  const base = loadSpotPolicy();
  const policy: SpotPolicy = { ...base, watch: { ...base.watch, concurrency: 4, deadlineS: 2, writeReserveS: 0.2 } };
  const gapMin = 1 + ((seed * 5) % 15);          // the second reclaim lands 1..15 min after the first (inside 16 min)
  const run = async (sub: string, offerB: string) => {
    const r = join(root, sub); mkdirSync(r, { recursive: true });
    const launched = iso(T0, -120);
    const f = emptyFleet();
    f.workers = [worker(policy, `spot-a${seed}`, 'aws-spot-r8g-2xl-c', launched), worker(policy, `spot-b${seed}`, offerB, launched),
      worker(policy, `spot-c${seed}`, 'aws-spot-m7g-2xl-a', launched)];
    saveFleet({ root: r, now: T0 }, f);
    // the cloud says terminated for exactly one host per watch tick, with its real transition time
    const tick = async (host: string, now: Date) => nodeWatch(guardianDeps(r, now, policy, {
      spotAsync: async (step, h) => (step === 'cloud' && h === host
        ? { status: 0, stdout: JSON.stringify({ state: 'terminated', transitionTime: now.toISOString(), reason: 'Server.SpotInstanceTermination' }), stderr: '' }
        : step === 'cloud' ? { status: 0, stdout: JSON.stringify({ state: 'running' }), stderr: '' } : { status: 1, stdout: '', stderr: '' }),
    }));
    await tick(`spot-a${seed}`, T0);
    await tick(`spot-b${seed}`, at(T0, gapMin));
    const check = at(T0, gapMin + 1);
    const fleet = loadFleet(r);
    const hold = massHold(fleet, policy, check);
    // the launch's zone cooloff set, as nodeLaunch derives it from the same ledger rows (preemptions within zone_cooloff_h)
    const zoneOf = new Map(fleet.workers.map(w => [w.host, w.zone]));
    const preemptedZones = new Set(fleet.preemptions.filter(p => (check.getTime() - (preemptionTime(p) ?? check).getTime()) / 60_000 <= policy.price.zoneCooloffH * 60)
      .map(p => zoneOf.get(p.host)).filter((z): z is string => !!z));
    const spotOffers = policy.offers.filter(o => o.provider === 'aws' && o.market === 'spot');
    const ranked = rankOffers({ ...policy, offers: spotOffers }, { prices: Object.fromEntries(spotOffers.map(o => [o.id, 0.1])), onDemand: {}, hold, spentUsd: 0, preemptedZones,
      scores: Object.fromEntries(spotOffers.map(o => [o.id, 7])) });
    return { gone: fleet.workers.filter(w => w.state === 'gone').map(w => w.host).sort(), preemptions: fleet.preemptions.length, hold: hold ? hold.split(' — ')[0] : null,
      preemptedZones: [...preemptedZones].sort(), firstZone: ranked.usable[0]?.offer.zone ?? null, usable: ranked.usable.length };
  };
  const samePool = await run('same-pool', 'aws-spot-r8g-2xl-c');      // r8g.2xlarge @ 2c twice
  const twoPools = await run('two-pools', 'aws-spot-m7g-2xl-c');      // r8g @ 2c ⊕ m7g @ 2c — one zone, two pools
  return { gapMin, samePool, twoPools };
}

// ── ⓙ relaunch storm ───────────────────────────────────────────────────────────────────────────────────────────────────
function sceneJ(seed: number) {
  const pol = loadSpotPolicy();
  const now = T0;
  const facts = (o: Partial<SpotFacts> = {}): SpotFacts => ({ at: now.toISOString(), autoscale: { at: now.toISOString(), pressureOn: true, sustained: true, why: 'sim desk queue', onDemandStartAllowed: false }, monthSpendUsd: 0, load: {}, leases: [],
    demand: { extra: 3, why: 'sim desk queue' }, runRateUsd: 0, hoursLeft: 24, spotMonthUsd: 0, phase: 'hq_local', worldHosts: null, ...o });
  // reclaimed-then-relaunched rows of the last hour: every one launched (instanceId) and gone again
  const storm = (n: number): SpotFleet => {
    const f = emptyFleet();
    f.workers = Array.from({ length: n }, (_, i) => worker(pol, `spot-j${seed}-${i}`, pol.offers[i % 4]!.id, iso(now, -50 + i), { state: 'gone', endedAt: iso(now, -40 + i) }));
    return f;
  };
  const want = 3;                                // demand.extra 3 · floor 0 (hq_local)
  const cap = want + pol.scaleUp.stepMax;
  const launch = (f: SpotFleet, x: SpotFacts) => guardSpot(f, x, { ...pol, fleet: { ...pol.fleet, minWorkers: 0 } }, now).find(c => c.action === 'launch')!;
  const atCap = launch(storm(cap), facts());
  const over = launch(storm(cap + 1 + (seed % 3)), facts());
  const pace = launch(storm(1), facts({ runRateUsd: 1000 }));
  return { cap, atCap: { allowed: atCap.allowed, deny: atCap.deny ?? null }, over: { allowed: over.allowed, deny: (over.deny ?? '').split(' ').slice(0, 4).join(' ') },
    pace: { allowed: pace.allowed, deny: (pace.deny ?? '').split(' $')[0] } };
}

// ── ⓚ zombie misjudgment of a working spot ────────────────────────────────────────────────────────────────────────────
async function sceneK(root: string, seed: number) {
  const pol = loadSpotPolicy();
  const host = `spot-k${seed}`; const peer = `spot-kp${seed}`;
  const f = emptyFleet();
  f.workers = [worker(pol, host, pol.offers[0]!.id, iso(T0, -60 * (1 + (seed % 4)))), worker(pol, peer, pol.offers[1]!.id, iso(T0, -60))];
  saveFleet({ root, now: T0 }, f);
  const busy = pol.fleet.idleLoadPerCpuMax * (3 + seed);
  // the registry fell behind (a transport failure under load) — the working spot is absent, its peer present
  const d = guardianDeps(root, T0, pol, { load: { [host]: busy, [peer]: busy }, worldHosts: [peer] });
  await runSpotNode('facts', d); await runSpotNode('guard', d);
  const c = candidates(root).filter(x => x.action === 'retire' && x.host === host);
  return { retired: c.some(x => x.allowed), why: c.map(x => (x.allowed ? x.why : x.deny ?? '').split(' ')[0]) };
}

// ── ⓛ idle retire ⨯ placement, same tick ──────────────────────────────────────────────────────────────────────────────
async function sceneL(root: string, seed: number) {
  const pol = loadSpotPolicy();
  const host = `spot-l${seed}`;
  const groot = join(root, 'guardian'); const cdir = join(root, 'conductor'); mkdirSync(groot, { recursive: true }); mkdirSync(cdir, { recursive: true });
  const f = emptyFleet();
  f.workers = [worker(pol, host, pol.offers[0]!.id, iso(T0, -180), { idleSince: iso(T0, -(pol.fleet.idleMin + seed)) })];
  saveFleet({ root: groot, now: T0 }, f);
  const goal = `EDGE-L-${seed}`;
  writeFileSync(join(cdir, 'ledger.json'), JSON.stringify({ goals: { [goal]: conductorGoal(goal, T0) }, batches: {}, pregates: {} }));
  const retired: string[] = []; const launches: Array<{ host: string; batch: string }> = [];
  let registry = [host];
  const ports = conductorPorts({ hosts: () => registry, preemptible: h => h.startsWith('spot-'), launches,
    readBatch: (h) => (retired.includes(h) ? { unreachable: 'ssh: connect to host port 22: Connection refused' } : null) });
  const cpol = loadFleetConductorPolicy();
  const cd = (min: number): ConductorDeps => ({ now: at(T0, min), dir: cdir, runId: 'sim', policy: cpol, ports });
  // one tick: the guardian reads its facts (load 0 — the batch has not started), the conductor places on the same host, the guardian retires
  const gd = guardianDeps(groot, T0, pol, { load: { [host]: 0 }, worldHosts: [host], hqLocal: true, retired });
  await runSpotNode('facts', gd); await runSpotNode('guard', gd);
  nodePlace(cd(0));
  await runSpotNode('decide', gd);
  const r = await runSpotNode('retire', gd);
  registry = registry.filter(h => !retired.includes(h));
  const placedOn = launches.map(x => x.host);
  // harvest ticks every 10 min until the conductor gives the goal back
  let requeuedAtMin: number | null = null;
  for (let m = 10; m <= 60 && requeuedAtMin === null; m += 10) {
    nodeHarvest(cd(m));
    if (readLedger({ dir: cdir }).goals[goal]?.status === 'verified') requeuedAtMin = m;
  }
  const g = readLedger({ dir: cdir }).goals[goal]!;
  return { placedOn, retireDone: (r.done as string[] | undefined) ?? [], requeuedAtMin, attempts: g.attempts, cls: g.cls ?? null };
}

// ── ⓝ ledger row missing ──────────────────────────────────────────────────────────────────────────────────────────────
async function sceneN(root: string, seed: number) {
  const base = loadSpotPolicy();
  const pol: SpotPolicy = { ...base, watch: { ...base.watch, concurrency: 4, deadlineS: 2, writeReserveS: 0.2 } };
  const ghost = `spot-ghost${seed}`; const old = `spot-n-old${seed}`;
  const f = emptyFleet();
  f.workers = [worker(pol, old, pol.offers[0]!.id, iso(T0, -600), { state: 'retired', endedAt: iso(T0, -300) })];
  saveFleet({ root, now: T0 }, f);
  const terminated: string[] = [];
  const d = guardianDeps(root, T0, pol, { worldHosts: [], spotAsync: async (step, h) => {
    if (step === 'terminate') { terminated.push(h); return { status: 0, stdout: '{}', stderr: '' }; }
    if (step === 'cloud') return { status: 0, stdout: JSON.stringify({ state: 'terminated', transitionTime: T0.toISOString() }), stderr: '' };
    return { status: 1, stdout: '', stderr: '' };
  } });
  const drill = await runDrill('drill-retire', d, ghost);
  const watch = await nodeWatch(d);
  await runSpotNode('facts', d); await runSpotNode('guard', d);
  const after = loadFleet(root);
  return {
    drill: { outcome: drill.outcome, done: (drill.done as string[] | undefined) ?? [], error: (drill.error as string | undefined) ?? null, terminated },
    retiredRow: { watchWrote: (watch.wrote as string[]).length, preemptions: after.preemptions.length, state: after.workers.find(w => w.host === old)?.state ?? null,
      candidates: candidates(root).filter(c => c.host === old).length },
  };
}

// ── ⓖ long-lived hand session reclaimed ───────────────────────────────────────────────────────────────────────────────
function sceneG(root: string, seed: number) {
  const host = `spot-g${seed}`; const next = `hand-g${seed}`;
  const cdir = join(root, 'conductor'); mkdirSync(cdir, { recursive: true });
  const goal = `EDGE-G-${seed}`; const batch = `fc-sim-g${seed}`;
  const g = { ...conductorGoal(goal, T0, 'placed'), batch, host };
  writeFileSync(join(cdir, 'ledger.json'), JSON.stringify({ goals: { [goal]: g }, pregates: {},
    batches: { [batch]: { id: batch, host, goals: [goal], at: iso(T0, -90), state: 'placed', account: null, executionPath: 'mission', hostClass: 'spot', explored: [],
      goalKinds: { [goal]: 'implement' }, missionDoor: 'native', missionId: `m-${seed}`, lastReplyAt: iso(T0, -5) } } }));
  const launches: Array<{ host: string; batch: string }> = [];
  let hosts = [host, next];
  const ports = conductorPorts({ hosts: () => hosts, preemptible: h => h.startsWith('spot-'), goingAway: h => h === host, launches,
    readMission: () => ({ unreachable: 'ssh: connect to host port 22: Connection timed out' }) });
  const cpol = loadFleetConductorPolicy();
  const cd = (min: number): ConductorDeps => ({ now: at(T0, min), dir: cdir, runId: 'sim', policy: cpol, ports });
  // the spot is reclaimed at T0 (going-away fact up, ssh silent); the registry drops it after the first tick
  const timeline: Array<{ min: number; batch: string; goal: string }> = [];
  let lostAtMin: number | null = null;
  for (let m = 0; m <= 240; m += 10) {
    if (m === 10) hosts = [next];
    nodeHarvest(cd(m));
    const l = readLedger({ dir: cdir });
    timeline.push({ min: m, batch: l.batches[batch]!.state, goal: l.goals[goal]!.status });
    if (l.batches[batch]!.state === 'lost') { lostAtMin = m; break; }
  }
  // the next placement: does the goal text carry the session (conversation) or the worktree of the lost mission?
  if (lostAtMin !== null) nodePlace(cd(lostAtMin + 1));
  const after = readLedger({ dir: cdir }).goals[goal]!;
  const nextText = after.goal ?? '';
  return { lostAtMin, lostAfterMin: cpol.placement.lostAfterMin, placedNext: launches.map(x => x.host), resumedFrom: after.resumedFrom ?? null,
    carriesSession: /RESUME FROM CHECKPOINT|session|conversation/i.test(nextText), timeline: timeline.slice(0, 3) };
}

const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-EDGE-D',
    title: 'Same pool reclaimed twice inside 16 min → no global hold, the zone is cooled · two pools in one zone → mass-preemption hold',
    async run(ctx) {
      const r = await sceneD(join(ctx.universeRoot, `edge-d-s${ctx.seed}`), ctx.seed);
      ctx.recorder.event('spot-edge.D', r as unknown as Record<string, unknown>);
      const good = eq(r.samePool.preemptions, 2) && r.samePool.hold === null && eq(r.samePool.preemptedZones, ['ap-northeast-2c']) && r.samePool.firstZone !== 'ap-northeast-2c'
        && r.twoPools.hold !== null && r.twoPools.hold.startsWith('mass preemption (2 pools') && r.twoPools.usable === 0;
      return good ? ok() : fail('same-zone reclaims did not cool the zone (or two pools did not hold spot launches)', r);
    },
  },
  {
    id: 'SPOT-EDGE-J',
    title: 'A relaunch storm after reclaims stops at the runaway cap (launches last hour > want + step_max) and at the budget-pace cap',
    async run(ctx) {
      const r = sceneJ(ctx.seed);
      ctx.recorder.event('spot-edge.J', r as unknown as Record<string, unknown>);
      const good = r.atCap.allowed && !r.over.allowed && r.over.deny.startsWith('runaway: launches last hour') && !r.pace.allowed && r.pace.deny.startsWith('runaway: budget pace');
      return good ? ok() : fail('the relaunch storm was not stopped by the runaway or budget-pace cap', r);
    },
  },
  {
    id: 'SPOT-EDGE-K',
    title: 'A busy, working spot absent from the world registry (no lease) is not retired as a zombie',
    async run(ctx) {
      const r = await sceneK(join(ctx.universeRoot, `edge-k-s${ctx.seed}`), ctx.seed);
      ctx.recorder.event('spot-edge.K', r as unknown as Record<string, unknown>);
      return !r.retired ? ok() : gap(SPOT_EDGE_GUARDIAN_GAPS.K, r);
    },
  },
  {
    id: 'SPOT-EDGE-L',
    title: 'The idle retire does not end a spot the conductor placed a batch on in the same tick',
    async run(ctx) {
      const r = await sceneL(join(ctx.universeRoot, `edge-l-s${ctx.seed}`), ctx.seed);
      ctx.recorder.event('spot-edge.L', r as unknown as Record<string, unknown>);
      if (r.placedOn.length !== 1) return fail('the conductor did not place the goal on the idle spot — the race was not staged', r);
      return r.retireDone.length === 0 ? ok() : gap(SPOT_EDGE_GUARDIAN_GAPS.L, r);
    },
  },
  {
    id: 'SPOT-EDGE-N',
    title: 'A ledger row missing: drill-retire of an unknown host says so · a retired row is never watched or retired again',
    async run(ctx) {
      const r = await sceneN(join(ctx.universeRoot, `edge-n-s${ctx.seed}`), ctx.seed);
      ctx.recorder.event('spot-edge.N', r as unknown as Record<string, unknown>);
      const retiredRowOk = r.retiredRow.watchWrote === 0 && r.retiredRow.preemptions === 0 && r.retiredRow.state === 'retired' && r.retiredRow.candidates === 0;
      if (!retiredRowOk) return fail('a retired ledger row was watched or retired again', r);
      return r.drill.outcome !== 'ok' ? ok() : gap(SPOT_EDGE_GUARDIAN_GAPS.N, r);
    },
  },
  {
    id: 'SPOT-EDGE-G',
    title: 'A long-lived hand mission on a reclaimed spot is taken over (conversation ⊕ worktree) on another host',
    async run(ctx) {
      const r = sceneG(join(ctx.universeRoot, `edge-g-s${ctx.seed}`), ctx.seed);
      ctx.recorder.event('spot-edge.G', r as unknown as Record<string, unknown>);
      const takenOver = r.lostAtMin !== null && r.lostAtMin <= 20 && r.placedNext.length === 1 && r.carriesSession;
      return takenOver ? ok() : gap(SPOT_EDGE_GUARDIAN_GAPS.G, r);
    },
  },
];
