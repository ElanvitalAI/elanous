// SPOT-LIFE-RETIRE-BUSY — max_life_h retires a busy spot once no lease holds it · a ready spot absent from the world registry is a zombie.
// Real path: nodeFacts → nodeGuard (src/res-graphs/spot-workers.ts) over a temp state root. Stand-ins: the clock, the ssh load signal,
// the lease list and the world registry host list (external boundaries only). Numbers come from graphs/policies/guardian-spot-workers.yaml.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Lease } from '../../../res-graphs/burst.js';
import { emptyFleet, loadSpotPolicy, runSpotNode, saveFleet, type SpotCandidate, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const SPOT_LIFE_HOSTS = { oldBusy: 'spot-old-busy', zombie: 'spot-zombie', youngBusy: 'spot-young-busy', youngIdle: 'spot-young-idle' } as const;

export interface SpotLifeTick { retire: string[]; why: Record<string, string> }
export interface SpotLifeObserved { leaseHeld: SpotLifeTick; leaseEnded: SpotLifeTick; worldUnread: SpotLifeTick;
  /** SPOT-ZOMBIE-BUSY (12-11 22:49 e8ed5545 killed mid-capsule): a zombie with a placed conductor batch · an unread conductor ledger ·
   *  an unread load signal — each injected at its nodeFacts boundary — is kept (never killed on an unobserved «quiet») */
  zombieBusy: SpotLifeTick; ledgerUnread: SpotLifeTick; loadUnread: SpotLifeTick }

/** One guardian tick (facts → guard) on a temp root: retire candidates by host with their reason word. */
type Placed = Record<string, number> | 'throws';
async function tick(root: string, now: Date, leases: Lease[], worldHosts: string[] | null, load: Record<string, number>, placed: Placed = {}, silent: readonly string[] = []): Promise<SpotLifeTick> {
  const policy = loadSpotPolicy();
  const d = {
    root, now, policy,
    // the ssh `signal` step: «load1 load5 load15» ⊕ ncpu — one core, so load1 is the load per cpu
    // a silent host = the ssh signal step fails (exit 255) → nodeFacts records load null
    res: (_step: string, host: string) => silent.includes(host) ? { status: 255, stdout: '', stderr: 'ssh: connect timed out' } : ({ status: 0, stdout: `${load[host] ?? 0} 0 0\n1\n`, stderr: '' }),
    // the conductor ledger boundary (live: loop-agents/fleet-conductor/ledger.json) — 'throws' = an unreadable ledger
    placedBatches: () => { if (placed === 'throws') throw new Error('conductor ledger unreadable'); return placed; },
    leases: () => leases,
    rosterSampleMin: () => policy.launchWhen.maxFactAgeMin,
    worldHosts: () => worldHosts,
    facts: { register: () => undefined, retire: () => undefined },
  } as unknown as SpotDeps;
  await runSpotNode('facts', d);
  await runSpotNode('guard', d);
  const c = JSON.parse(readFileSync(join(root, 'spot-workers', 'candidates.json'), 'utf8')) as { candidates: SpotCandidate[] };
  const retire = c.candidates.filter(x => x.action === 'retire' && x.allowed && x.host).map(x => x.host!).sort();
  const why: Record<string, string> = {};
  for (const x of c.candidates) if (x.action === 'retire' && x.host) why[x.host] = x.why.split(' ')[0]!;
  return { retire, why };
}

/** Seed the fleet ledger (old = past max_life_h · young = half of it) and run three ticks: lease held · lease ended · registry unread. */
export async function observeSpotLifeRetire(root: string, now: Date): Promise<SpotLifeObserved> {
  const pol = loadSpotPolicy();
  const offer = pol.offers[0]!;
  const lifeMin = pol.fleet.maxLifeH * 60;
  const at = (minAgo: number): string => new Date(now.getTime() - minAgo * 60_000).toISOString();
  const row = (host: string, launchedMinAgo: number): SpotWorker => ({ host, offerId: offer.id, provider: offer.provider, market: offer.market, region: offer.region,
    zone: offer.zone, type: offer.type, instanceId: `i-${host}`, publicIp: null, tailnetIp: null, hourlyUsd: offer.maxHourlyUsd, state: 'ready',
    launchedAt: at(launchedMinAgo), stateAt: at(launchedMinAgo) });
  const fleet = emptyFleet();
  fleet.workers = [row(SPOT_LIFE_HOSTS.oldBusy, lifeMin + pol.fleet.idleMin), row(SPOT_LIFE_HOSTS.zombie, lifeMin / 2),
    row(SPOT_LIFE_HOSTS.youngBusy, lifeMin / 2), row(SPOT_LIFE_HOSTS.youngIdle, lifeMin / 2)];
  saveFleet({ root, now }, fleet);
  const busy = pol.fleet.idleLoadPerCpuMax * 2;
  // the zombie is QUIET (SPOT-ZOMBIE-BUSY: only an observed-quiet zombie is killed)
  const load = { [SPOT_LIFE_HOSTS.oldBusy]: busy, [SPOT_LIFE_HOSTS.zombie]: 0, [SPOT_LIFE_HOSTS.youngBusy]: busy, [SPOT_LIFE_HOSTS.youngIdle]: 0 };
  const world = [SPOT_LIFE_HOSTS.oldBusy, SPOT_LIFE_HOSTS.youngBusy, SPOT_LIFE_HOSTS.youngIdle];
  const held: Lease[] = [SPOT_LIFE_HOSTS.oldBusy, SPOT_LIFE_HOSTS.zombie].map(host => ({ id: `lease-${host}`, host, ttlMin: lifeMin, budgetUsd: null,
    reason: 'sim', requester: 'sim', state: 'active', requestedAt: at(pol.fleet.idleMin), startedAt: at(pol.fleet.idleMin), endsAt: at(-pol.fleet.idleMin) }));
  const leaseHeld = await tick(root, now, held, world, load);
  const leaseEnded = await tick(root, now, held.map(l => ({ ...l, state: 'stopped', stoppedAt: now.toISOString() })), world, load);
  const worldUnread = await tick(root, now, [], null, load);
  const ended = held.map(l => ({ ...l, state: 'stopped' as const, stoppedAt: now.toISOString() }));
  const zombieBusy = await tick(root, now, ended, world, load, { [SPOT_LIFE_HOSTS.zombie]: 1 });
  const ledgerUnread = await tick(root, now, ended, world, load, 'throws');
  const loadUnread = await tick(root, now, ended, world, load, {}, [SPOT_LIFE_HOSTS.zombie]);
  return { leaseHeld, leaseEnded, worldUnread, zombieBusy, ledgerUnread, loadUnread };
}

export const SPOT_LIFE_EXPECTED: SpotLifeObserved = {
  leaseHeld: { retire: [], why: {} },
  leaseEnded: { retire: ['spot-old-busy', 'spot-zombie'], why: { 'spot-old-busy': 'life', 'spot-zombie': 'zombie' } },
  worldUnread: { retire: ['spot-old-busy'], why: { 'spot-old-busy': 'life' } },
  zombieBusy: { retire: ['spot-old-busy'], why: { 'spot-old-busy': 'life', 'spot-zombie': 'absent' } },
  ledgerUnread: { retire: ['spot-old-busy'], why: { 'spot-old-busy': 'life', 'spot-zombie': 'absent' } },
  loadUnread: { retire: ['spot-old-busy'], why: { 'spot-old-busy': 'life', 'spot-zombie': 'absent' } },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-LIFE-RETIRE-BUSY',
  title: 'max_life_h retires a busy spot at lease end · a spot absent from the world registry retires as a zombie',
  async run(ctx) {
    const observed = await observeSpotLifeRetire(join(ctx.universeRoot, 'spot-life'), new Date('2026-12-11T03:00:00Z'));
    ctx.recorder.event('spot-life-retire', observed as unknown as Record<string, unknown>);
    const ok = JSON.stringify(observed) === JSON.stringify(SPOT_LIFE_EXPECTED);
    return ok ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(SPOT_LIFE_EXPECTED)}, got ${JSON.stringify(observed)}` };
  },
}];
