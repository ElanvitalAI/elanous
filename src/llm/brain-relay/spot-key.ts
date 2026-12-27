// SPOT-AGY-RELAY: a rented spot's own relay key. HQ keeps only its hash, on the lease record. A key counts while its lease is active, its
// machine is live in the fleet ledger with no reclaim notice, and the request comes from that machine's tailnet address.
// 세 얼굴: 관측 = lease ledger ⊕ relay audit rows · 판단 근거 = lease ⊕ fleet row ⊕ peer · 수복과 인계 = refused → the capsule reports why; HQ re-issues.
import { createHash } from 'node:crypto';
import type { SpotFleet } from '../../res-graphs/spot-workers.js';
import { readStaticLeaseRecords, staticLeaseStatus, revokeStaticLeases, STATIC_LEASE_LEDGER_DIR, type StaticLeaseDeps, type StaticLeaseRecord } from '../../secret/static-lease.js';
import { spotKeyOpens, type RelayPolicy } from './policy.js';
import { relayLeaseRows } from './serve-facts.js';

/** Pure. A voluntary drain keeps the key: the machine leaves only after its running work ends. A reclaim notice ends it at once. */
export function spotKeyOf(bearer: string, peer: string, policy: Pick<RelayPolicy, 'spotKey'>, leases: readonly StaticLeaseRecord[], fleet: Pick<SpotFleet, 'workers'>, now: number): { backends: string[] } | null {
  if (!policy.spotKey || !bearer.startsWith('esk_')) return null;
  const sha256 = createHash('sha256').update(bearer).digest('hex');
  const lease = leases.find(l => l.spotKey?.sha256 === sha256);
  // Both must name a backend: one taken off the policy is shut at once, one added needs a new key.
  const backends = lease?.spotKey ? spotKeyOpens(lease.spotKey, policy) : [];
  if (!lease || !backends.length || staticLeaseStatus(lease, now) !== 'active') return null;
  const w = fleet.workers.filter(x => x.host.toLowerCase() === lease.target).at(-1);
  return w && w.market === 'spot' && !w.endedAt && !w.notice && w.tailnetIp === peer && ['onboarding', 'ready', 'draining'].includes(w.state)
    ? { backends } : null;
}

function live() {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { getElanousConfigDir } = require('../../elanous-config-dir.js') as typeof import('../../elanous-config-dir.js');
  const { seatStateRoot } = require('../../seat/seat-identity.js') as typeof import('../../seat/seat-identity.js');
  const { resRoot } = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
  const { loadFleet } = require('../../res-graphs/spot-workers.js') as typeof import('../../res-graphs/spot-workers.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  return { configDir: getElanousConfigDir(), fleet: () => loadFleet(resRoot(process.env.ELANOUS_SEAT_STATE ?? seatStateRoot())) };
}

export function liveSpotKey(bearer: string, peer: string, policy: RelayPolicy): { backends: string[] } | null {
  if (!policy.spotKey || !bearer.startsWith('esk_')) return null;
  const l = live();
  // Every question of every spot asks this. Reading all 1,697 lease files each time kept the relay from anything else for up to 4.6 s, and its
  // brains then «did not start within 5 seconds» (12-25: 1,120 answers).
  return spotKeyOf(bearer, peer, policy, relayLeaseRows(l.configDir, readStaticLeaseRecords, STATIC_LEASE_LEDGER_DIR), l.fleet(), Date.now());
}

/** Every key still leased to a spot that has been returned is taken back in the ledger. The copy went with the machine. */
export async function releaseReturnedSpots(fleet: Pick<SpotFleet, 'workers'>, deps: StaticLeaseDeps = {}, signal?: AbortSignal): Promise<string[]> {
  const last = new Map(fleet.workers.map(w => [w.host.toLowerCase(), w]));
  const configDir = deps.configDir?.() ?? live().configDir;
  const hosts = new Set(readStaticLeaseRecords(configDir).filter(l => l.targetType === 'host' && !l.revokedAt).map(l => l.target)
    .filter(h => { const w = last.get(h); return w?.market === 'spot' && !!w.endedAt; }));
  const done: string[] = [];
  // Out of time: the rest keep their record and the next round takes them.
  for (const to of hosts) { if (signal?.aborted) break; await revokeStaticLeases({ to }, { ...deps, configDir: () => configDir, gone: true }); done.push(to); }
  return done;
}
