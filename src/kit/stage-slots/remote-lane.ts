import type { RemoteLanePolicy } from './policy.js';

// ── the remote lane ──────────────────────────────────────────────────────────────────────────────────────────────────

/** One registry host of the lane's route purpose with its RES host-slot ledger numbers. */
export interface LaneHost {
  readonly host: string;
  /** Routable for the purpose now (kit/resource-facts eligibility) · false = the why says why not. */
  readonly ok: boolean;
  readonly why: string;
  /** RES slot-capacity-policy for the host · null = no row (slots_per_host alone bounds it). */
  readonly capacity: number | null;
  /** Active host-slot leases. */
  readonly active: number;
  /** False when the seat ledger could not be read. */
  readonly seatsReadable?: boolean;
  readonly handActive?: number;
  readonly testReserve?: number;
  /** The guardian's last 1-min load and core count for the host (world registry host facts) · absent / null = unmeasured. */
  readonly load1?: number | null;
  readonly ncpu?: number | null;
  /** Guardian's per-host load-line override, when set. */
  readonly overloadLine?: number | null;
  readonly ramGb?: number | null;
}
export interface LanePlan {
  /** Open hosts, the least busy first, with the land slots each gives. */
  readonly open: ReadonlyArray<{ host: string; room: number }>;
  /** Total land slots the open hosts give. */
  readonly room: number;
  /** Total land slots every routable host could give (the cap's hard bound). */
  readonly roomAll: number;
  readonly closed: ReadonlyArray<{ host: string; why: string }>;
  /** Hosts open in the previous plan that dropped out now (closed at once · one incident each). */
  readonly dropped: ReadonlyArray<{ host: string; why: string }>;
}

/** The host's measured room: ⌊ncpu × headroom − load1⌋ (its free cores under the guardian's scale_headroom · overload alone
 *  shrinks it) · load unmeasured → LAND-LANE-ROOM-BY-CAPACITY: a known core count gives ⌊ncpu × unmeasured share⌋ (a
 *  conservative share of its capacity · at least 1) · nothing known → 1 (not-policy: one check at a time proves an unmeasured
 *  host — never 0, which would close a live host on a missing probe). */
export const measuredRoom = (h: LaneHost, headroom: number | null, unmeasuredShare: number | null = null, capacity: { overloadLine: number } | null = null): number => {
  const cores = typeof h.ncpu === 'number' && h.ncpu > 0 ? h.ncpu : null;
  // LAND-SLOTS-CAPACITY-ROOM: the capacity basis — the host's share of its cores while it is not overloaded (its own checks'
  // load is the slots in use, not lost room) · over the guardian's overload line → 0 (route away · the inspector).
  if (capacity && headroom !== null && typeof h.load1 === 'number' && cores !== null) return h.load1 / cores > capacity.overloadLine ? 0 : Math.max(0, Math.floor(cores * headroom));
  if (headroom !== null && typeof h.load1 === 'number' && cores !== null) return Math.max(0, Math.floor(cores * headroom - h.load1));
  return cores !== null && unmeasuredShare !== null ? Math.max(1, Math.floor(cores * unmeasuredShare)) : 1;
};

/** The land slots one host gives: min(slots_per_host — or the measured room when the policy has none —, free host-slot leases). */
type LaneRoomPolicy = Pick<RemoteLanePolicy, 'slotsPerHost'> & Partial<Pick<RemoteLanePolicy, 'ramGbPerSlot' | 'coresPerSlot' | 'headroom' | 'unmeasuredCpuShare' | 'unmeasuredSlotsPerHost' | 'roomBasis' | 'overloadLine'>> & { testReserve?: boolean };
export const hostRoom = (h: LaneHost, p: LaneRoomPolicy): number => {
  if (!h.ok) return 0;
  const line = h.overloadLine ?? p.overloadLine;
  const capacity = p.roomBasis === 'capacity' && typeof line === 'number' && Number.isFinite(line) ? { overloadLine: line } : null;
  const measured = measuredRoom(h, p.headroom ?? null, p.unmeasuredCpuShare ?? null, capacity);
  const unmeasured = p.headroom == null || typeof h.ncpu !== 'number' || !Number.isFinite(h.ncpu) || h.ncpu <= 0
    || typeof h.load1 !== 'number' || !Number.isFinite(h.load1);
  const defaultPer = p.slotsPerHost ?? (unmeasured ? p.unmeasuredSlotsPerHost ?? measured : measured);
  // Resource measurements only lower the registered per-host default; missing facts preserve it.
  const resourceBound = (value: number | null | undefined, perSlot: number | undefined) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && perSlot !== undefined
      ? Math.floor(value / perSlot) : defaultPer;
  const per = Math.min(defaultPer, resourceBound(h.ramGb, p.ramGbPerSlot), resourceBound(h.ncpu, p.coresPerSlot));
  const overloadBound = capacity && typeof h.load1 === 'number' && typeof h.ncpu === 'number' && h.ncpu > 0 && h.load1 / h.ncpu > capacity.overloadLine ? 0 : per;
  const free = h.capacity === null ? per : h.capacity - h.active;
  // Existing hand leases may predate the reserve. Only their share is reclaimed, never other consumers' slots.
  const reserved = p.testReserve && !unmeasured && h.capacity !== null
    ? Math.min(h.testReserve ?? 0, h.capacity - (h.active - (h.handActive ?? 0))) : 0;
  return Math.max(0, Math.min(per, overloadBound, Math.max(free, reserved)));
};

/** Open the least busy hosts until their room covers `need` (at least min_open_hosts) · close the rest. Input order = registry priority (ties). */
export function planRemoteLane(input: { hosts: readonly LaneHost[]; need: number; prevOpen: readonly string[]; policy: LaneRoomPolicy & Pick<RemoteLanePolicy, 'minOpenHosts'> }): LanePlan {
  const rooms = input.hosts.map((h, i) => ({ h, i, room: hostRoom(h, input.policy) }));
  const usable = rooms.filter((r) => r.room > 0).sort((a, b) => b.room - a.room || a.i - b.i);
  const open: Array<{ host: string; room: number }> = [];
  let room = 0;
  for (const r of usable) {
    if (room >= input.need && open.length >= input.policy.minOpenHosts) break;
    open.push({ host: r.h.host, room: r.room }); room += r.room;
  }
  const openSet = new Set(open.map((o) => o.host));
  const closed = rooms.filter((r) => !openSet.has(r.h.host)).map((r) => ({ host: r.h.host,
    why: !r.h.ok ? r.h.why : r.room === 0 ? roomWhy(r.h) : 'not needed for the slot count' }));
  const known = new Map(rooms.map((r) => [r.h.host, r] as const));
  const dropped = input.prevOpen.filter((h) => !openSet.has(h)).flatMap((h) => {
    const r = known.get(h);
    if (!r) return [{ host: h, why: 'gone from the world registry' }];
    if (!r.h.ok) return [{ host: h, why: r.h.why }];
    if (r.room === 0) return [{ host: h, why: roomWhy(r.h) }];
    return []; // closed because it is not needed — not a fault
  });
  return { open, room, roomAll: usable.reduce((n, r) => n + r.room, 0), closed, dropped };
}

/** Why a routable host gives no room: its leases are full, or its measured load is over the headroom (overload = a loss signal). */
const roomWhy = (h: LaneHost): string => h.capacity !== null && h.capacity - h.active <= 0 ? `host-slot leases full (${h.active}/${h.capacity})`
  : typeof h.load1 === 'number' && typeof h.ncpu === 'number' ? `host load ${h.load1}/${h.ncpu} over the headroom` : `host-slot leases full (${h.active}/${h.capacity})`;

/** Which open host checks the n-th land of a tick: each pick takes the host with the most room left (ties: lane order). */
export function ratchetOrder(open: LanePlan['open'], n: number): string[] {
  const left = open.map((o) => ({ host: o.host, left: o.room }));
  const out: string[] = [];
  for (let k = 0; k < n && left.length; k++) {
    const best = left.reduce((a, b) => (b.left > a.left ? b : a));
    out.push(best.host); best.left--;
  }
  return out;
}
