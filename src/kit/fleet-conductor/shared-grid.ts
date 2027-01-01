// GRID-OF-GRIDS (conductor side): place N captains for one shared job on N distinct servers with at least M distinct subscriptions.
// Observe = `shared-grid-placed` event + `l.lent` rows · judge = distinct hosts, distinct subscriptions, host room & brain pin ·
// recover = release a stopped/finished captain's lent seat via returnOnLedger.
import { brainKey, type CapsulePin } from './account-pin.js';
import { atTurn, event, heldHosts, hostBatchRoom, hostTier, lightBatchRoom, readLedger, saveLedger, type ConductorDeps, type Ledger } from './graph-nodes.js';
import { lentRows, residenceOf, returnOnLedger, type LentSeat } from './seat-lease.js';
import { withTurn } from './turn.js';

export interface SharedCaptainPlacement {
  readonly captain: string;
  readonly host: string;
  readonly residence: string;
  readonly subscription: string;
  readonly seat: string;
  readonly epoch: number;
  readonly places: number;
  readonly until: number;
}

export interface SharedPlacementAsk {
  readonly jobId: string;
  readonly count: number;
  readonly minSubscriptions: number;
  readonly until: number;
  readonly placesPerCaptain?: number;
  readonly excludeHosts?: readonly string[];
}

export type SharedPlacementResult =
  | { readonly ok: true; readonly placements: readonly SharedCaptainPlacement[] }
  | { readonly ok: false; readonly reason: string };

const PLAIN_NAME = /^[\w-]{1,80}$/u;

/** Extract a canonical subscription identifier from a host's accountPin, or null if no subscription/brain is available. */
export function subscriptionOfPin(pin: CapsulePin): string | null {
  if (pin.wait) return null;
  if (pin.brain) return brainKey(pin.brain.payer, pin.brain.account);
  if (pin.account) return `account:${pin.account}`;
  return null;
}

/** Place `ask.count` captains on distinct servers with at least `ask.minSubscriptions` distinct subscriptions. */
export function placeSharedCaptainsOnLedger(d: ConductorDeps, l: Ledger, ask: SharedPlacementAsk): SharedPlacementResult {
  if (!PLAIN_NAME.test(ask.jobId)) throw new Error('shared jobId must be a plain name');
  if (!Number.isSafeInteger(ask.count) || ask.count < 1) return { ok: false, reason: 'captain count must be >= 1' };
  if (!Number.isSafeInteger(ask.minSubscriptions) || ask.minSubscriptions < 1 || ask.minSubscriptions > ask.count) {
    return { ok: false, reason: 'minSubscriptions must be between 1 and count' };
  }

  const now = d.now.getTime();
  const p = d.policy.grid;
  const until = Math.min(ask.until, now + p.seatMin * 60_000);
  if (!(until > now)) return { ok: false, reason: 'shared job deadline is already past' };

  const held = heldHosts(d, l);
  const excluded = new Set(ask.excludeHosts ?? []);
  const alreadyLentHosts = new Set(lentRows(l).filter(s => s.batch === ask.jobId && s.until > now).map(s => s.host));

  interface Candidate {
    readonly host: string;
    readonly room: number;
    readonly tier: number;
    readonly subscription: string;
  }

  const candidates: Candidate[] = [];
  for (const host of d.ports.hosts(d.policy.placement.purpose)) {
    if (d.ports.gateway?.(host) || held.has(host) || excluded.has(host) || alreadyLentHosts.has(host)) continue;
    if (d.ports.drain?.(host) || d.ports.goingAway?.(host)) continue;
    const placed = hostBatchRoom(d, l, host).placed;
    const room = lightBatchRoom(d, l, host, placed)?.left ?? 0;
    if (room <= 0) continue;
    let subscription: string | null = null;
    try {
      subscription = subscriptionOfPin(d.ports.accountPin(host));
    } catch {
      subscription = null;
    }
    if (!subscription) continue;
    candidates.push({ host, room, tier: hostTier(d, host), subscription });
  }

  candidates.sort((a, b) => a.tier - b.tier || b.room - a.room || a.host.localeCompare(b.host));

  const picked: Candidate[] = [];
  const usedHosts = new Set<string>();
  const usedSubs = new Set<string>();

  // Pass 1: maximize distinct subscriptions first.
  for (const c of candidates) {
    if (picked.length >= ask.count) break;
    if (usedHosts.has(c.host) || usedSubs.has(c.subscription)) continue;
    picked.push(c);
    usedHosts.add(c.host);
    usedSubs.add(c.subscription);
  }

  // Pass 2: fill any remaining captain slots on other distinct hosts.
  for (const c of candidates) {
    if (picked.length >= ask.count) break;
    if (usedHosts.has(c.host)) continue;
    picked.push(c);
    usedHosts.add(c.host);
    usedSubs.add(c.subscription);
  }

  if (picked.length < ask.count) {
    return { ok: false, reason: `only ${picked.length} of ${ask.count} distinct servers with room and a brain subscription` };
  }
  if (usedSubs.size < ask.minSubscriptions) {
    return { ok: false, reason: `only ${usedSubs.size} of ${ask.minSubscriptions} distinct subscriptions available` };
  }

  const maxPlaces = ask.placesPerCaptain ?? p.residencePlaces;
  const placements: SharedCaptainPlacement[] = picked.map((c, idx) => {
    const epoch = (l.lentEpoch = (l.lentEpoch ?? 0) + 1);
    const captain = `${ask.jobId}-c${idx + 1}`;
    const places = Math.max(1, Math.min(c.room, maxPlaces));
    const seatId = `s${epoch}`;
    const seatRow: LentSeat = {
      seat: seatId,
      host: c.host,
      residence: residenceOf(c.host),
      captain,
      batch: ask.jobId,
      places,
      epoch,
      at: d.now.toISOString(),
      until,
      end: ask.until,
    };
    (l.lent ??= {})[seatId] = seatRow;
    return {
      captain,
      host: c.host,
      residence: seatRow.residence,
      subscription: c.subscription,
      seat: seatId,
      epoch,
      places,
      until,
    };
  });

  event(d, {
    kind: 'shared-grid-placed',
    jobId: ask.jobId,
    captains: placements.map(p => ({ captain: p.captain, host: p.host, subscription: p.subscription, places: p.places })),
    subscriptions: [...usedSubs].sort(),
  });

  return { ok: true, placements };
}

export function releaseSharedCaptainOnLedger(d: ConductorDeps, l: Ledger, captain: string, seat: Pick<LentSeat, 'seat' | 'epoch'>): number {
  return returnOnLedger(d, l, captain, [seat]);
}

async function inTurn<T>(d: ConductorDeps, change: (l: Ledger) => T): Promise<T> {
  const r = await withTurn(d, d.policy.lock.turnWaitSec * 1000, () => {
    const l = readLedger(d);
    const out = change(l);
    saveLedger(atTurn(d), l);
    return out;
  });
  if (!r.ok) throw new Error(`the ledger stayed with ${r.late}`);
  return r.value;
}

export const placeSharedCaptains = (d: ConductorDeps, ask: SharedPlacementAsk): Promise<SharedPlacementResult> =>
  inTurn(d, l => placeSharedCaptainsOnLedger(atTurn(d), l, ask));

export const releaseSharedCaptain = (d: ConductorDeps, captain: string, seat: Pick<LentSeat, 'seat' | 'epoch'>): Promise<number> =>
  inTurn(d, l => releaseSharedCaptainOnLedger(atTurn(d), l, captain, seat));
