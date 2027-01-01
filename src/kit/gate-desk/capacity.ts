// kit/gate-desk capacity — GATE-DESK 2b (LOOP-AGENT-V4-FANOUT · 내부 문서 `GATE-INTAKE` §6): the desk ⇄ guardian scale
// contract over ONE append-only ledger (<stateRoot>/gate-desk/capacity.jsonl · rows request · response · room · cooldown).
//
// S: 2a dispatches inside the guardian's room, but nobody asks for more room when the queue grows, nor gives it back when the queue
//    empties — a flood waits on the same two slots; a paid VM leased for a burst stays up.
// C: the desk must not execute resources (the guardian owns money and leases); the guardian must not decide which job runs first;
//    a scale loop must not flap (12-01 aws1: the issue window closed → its ready check failed again and again, every request
//    re-picked the same host).
// Q: what is the smallest contract that lets the desk ask, the guardian decide inside the budget and the signed plan, and both
//    stay calm?
// A: pure functions over the ledger rows — planScale (desk: demand → scale-up / scale-down request rows with hysteresis) and
//    decideCapacity (guardian: pending requests → response rows inside the signed resource plan cap and the monthly budget,
//    lease ports · flap cooldown · one room row). Every number = graphs/policies/job-kinds.yaml `capacity:`.
//
// 세 얼굴: 관측 = capacity.jsonl ⊕ <stateRoot>/gate-desk/last-scale.json ⊕ `eln job capacity` / 판단 근거 = each request's reason
//   {queued, oldestAgeMin, estMin, targetMin, running, room} · each response's why / 수복과 인계 = a request with no answer expires
//   by itself (expiresAt) · a refused budget → one card to OP per lane per month · a host that failed to come up fails_max times →
//   cooldown row (the next grant picks another host or refuses with the reason).
import { parse as parseYaml } from 'yaml';
import { onboardKindOf } from '../onboard-done/index.js';
import { readinessBlocks, readinessCurrent, type liveReadinessGate } from '../host-readiness/index.js';
import { registryBlock, healthBlock } from '../resource-facts/placement-health.js';
import { isRoutePurpose, servesPurpose } from '../resource-facts/route.js';
import type { HostFact } from '../resource-facts/types.js';
import { heldWaitsWhy, jobAvoidNow, matchesHostTags, type Job, type JobKind, type JobKinds } from './index.js';

const MIN = 60_000; // not-policy: unit conversion
const iso = (ms: number) => new Date(ms).toISOString();

export interface FlapPolicy { readonly failsMax: number; readonly windowMin: number; readonly cooldownMin: number }
export interface CapacityPolicy {
  readonly targetWaitMin: Readonly<Record<string, number>>;
  readonly estDefaultMin: Readonly<Record<string, number>>;
  readonly estWindow: number;
  readonly runningWindowMin: number;
  readonly scaleUpAfterMin: number;
  readonly scaleDownIdleMin: number;
  readonly minLeaseMin: number;
  readonly cooldownMin: number;
  readonly stepMaxSlots: number;
  readonly requestTtlMin: number;
  readonly leaseTtlMin: number;
  readonly slotsPerHost: number;
  readonly refusalCardAfter: number;
  readonly flap: FlapPolicy;
}

const num = (v: unknown, at: string, min = 0): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`job-kinds.yaml capacity.${at} must be a number ≥ ${min}`);
  return v;
};
const numMap = (v: unknown, at: string): Record<string, number> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`job-kinds.yaml capacity.${at} must map kind → minutes`);
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, num(x, `${at}.${k}`, 1)]));
};
/** Parse the `capacity:` block of graphs/policies/job-kinds.yaml — absent / malformed throws (no silent default). */
export function parseCapacityPolicy(text: string): CapacityPolicy {
  const doc = parseYaml(text) as { capacity?: Record<string, unknown> } | null;
  const c = doc?.capacity;
  if (!c || typeof c !== 'object') throw new Error('job-kinds.yaml: capacity: block required (GATE-DESK 2b)');
  const f = (c.flap ?? null) as Record<string, unknown> | null;
  if (!f) throw new Error('job-kinds.yaml capacity.flap required');
  return {
    targetWaitMin: numMap(c.target_wait_min, 'target_wait_min'), estDefaultMin: numMap(c.est_default_min, 'est_default_min'),
    runningWindowMin: num(c.running_window_min, 'running_window_min', 1),
    estWindow: num(c.est_window, 'est_window', 1), scaleUpAfterMin: num(c.scale_up_after_min, 'scale_up_after_min'),
    scaleDownIdleMin: num(c.scale_down_idle_min, 'scale_down_idle_min'), minLeaseMin: num(c.min_lease_min, 'min_lease_min'),
    cooldownMin: num(c.cooldown_min, 'cooldown_min'), stepMaxSlots: num(c.step_max_slots, 'step_max_slots', 1),
    requestTtlMin: num(c.request_ttl_min, 'request_ttl_min', 1), leaseTtlMin: num(c.lease_ttl_min, 'lease_ttl_min', 1),
    refusalCardAfter: typeof c.refusal_card_after === 'number' && Number.isFinite(c.refusal_card_after)
      ? Math.max(1, Math.min(100, Math.floor(c.refusal_card_after))) : 3,
    slotsPerHost: num(c.slots_per_host, 'slots_per_host', 1),
    flap: { failsMax: num(f.fails_max, 'flap.fails_max', 1), windowMin: num(f.window_min, 'flap.window_min', 1), cooldownMin: num(f.cooldown_min, 'flap.cooldown_min', 1) },
  };
}

// ── ledger rows ────────────────────────────────────────────────────────────────────────────────────────────────────────
interface RowBase { readonly v: 1; readonly id: string; readonly type: string; readonly at: string; readonly by: string; readonly why: string }
export interface ScaleReason { /** Checks that keep their place while a land hold stands. They are not in `queued` and ask for no server. */ readonly heldWaiting?: number; /** Waiting jobs of a background kind. They are not in `queued` and ask for no server. */ readonly backgroundWaiting?: number; readonly eligibleHosts?: readonly string[]; readonly hostRoom?: number; readonly capRoom?: number | null; readonly queued: number; readonly oldestAgeMin: number; readonly estMin: number; readonly targetMin: number; readonly running: number; readonly room: number; readonly needSlots: number;
  /** DESK-ROOM-AVOID-HONEST: free slots left out of `room` because every queued job of the group avoids that host · absent = 0. */
  readonly avoidedRoom?: number; readonly roomZero?: Readonly<Record<string, number>>;
  /** Total slots required by service time / target wait, before the fixed scale-request limit. */
  readonly requiredSlots?: number }
export interface RequestRow extends RowBase { readonly type: 'request'; readonly kind: 'scale-up' | 'scale-down' | 'reallocate'; readonly lane: string; readonly slots: number; readonly reason: ScaleReason; readonly jobKind?: string; readonly requiredHostTag?: string; readonly excludedHostTag?: string; readonly ttlMin: number; readonly expiresAt: string; readonly leaseIds?: readonly string[] }
export interface ResponseRow extends RowBase { readonly type: 'response'; readonly requestId: string; readonly requestKind: RequestRow['kind']; readonly lane: string; readonly decision: 'approved' | 'partial' | 'refused' | 'expired'; readonly grantedSlots: number; readonly hosts: readonly string[]; readonly leaseIds: readonly string[]; readonly costEstKrw: number; readonly noCandidateNeed?: number; readonly card?: string; readonly refusalClass?: RefusalClass; readonly cardKey?: string }
export interface RoomEntry { readonly host: string; readonly slots: number; readonly freeSlots: number; readonly leaseId: string; readonly grantedAt: string; readonly expiresAt: string | null }
export interface RoomRow extends RowBase { readonly type: 'room'; readonly lanes: Readonly<Record<string, readonly RoomEntry[]>> }
export interface CooldownRow extends RowBase { readonly type: 'cooldown'; readonly host: string; readonly fails: number; readonly until: string }
/** ASK-ANSWERS-WHEN-READY: what the spot fleet does for an ask the lease pool did not fill · `etaAt` only when the time is measured. */
export interface SupplyRow extends RowBase { readonly type: 'supply'; readonly requestId: string; readonly lane: string; readonly missionId?: string; readonly state: 'assigned' | 'building' | 'blocked'; readonly hosts: readonly string[]; readonly granted: number;
  readonly etaAt?: string; readonly limit?: string; readonly next?: string; readonly closed?: readonly { readonly provider: string; readonly failed: number; readonly why: string }[];
  readonly eta: { readonly known: boolean; readonly median_s: number | null; readonly p90_s: number | null; readonly samples: number; readonly few: boolean; readonly ok: number; readonly launched: number; readonly stage: string | null; readonly reason: string } }
export type CapRow = RequestRow | ResponseRow | RoomRow | CooldownRow | SupplyRow;

export function parseCapLedger(text: string): CapRow[] {
  const out: CapRow[] = [];
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    try { const r = JSON.parse(l) as CapRow; if (r && r.v === 1 && typeof r.type === 'string' && typeof r.at === 'string') out.push(r); } catch { /* a torn line is skipped */ }
  }
  return out;
}
const rid = (type: string, at: number, salt: string) => `${type}-${iso(at).replace(/[-:.TZ]/gu, '').slice(0, 14)}-${salt}`;

/** Requests with no response yet (the guardian's queue) — expired ones included (the guardian answers them «expired»). */
export function unanswered(rows: readonly CapRow[]): RequestRow[] {
  const done = new Set(rows.filter((r): r is ResponseRow => r.type === 'response').map((r) => r.requestId));
  return rows.filter((r): r is RequestRow => r.type === 'request' && !done.has(r.id));
}
export const latestRoom = (rows: readonly CapRow[]): RoomRow | null => { for (let i = rows.length - 1; i >= 0; i--) { const r = rows[i]!; if (r.type === 'room') return r; } return null; };

// ── desk side: demand → requests (hysteresis) ─────────────────────────────────────────────────────────────────────────
export interface LaneMemory { readonly overSince: number | null; readonly emptySince: number | null }
export interface ScaleState { readonly lanes: Readonly<Record<string, LaneMemory>> }
export interface LaneDemand extends ScaleReason { readonly lane: string; readonly jobKind?: string; readonly over: boolean; readonly empty: boolean; readonly held: number; readonly action: string; readonly capBound?: boolean;
  /** For each server of the lane: the checks it runs now and the ones it can still take (written with the desk's report). */
  readonly hosts?: Readonly<Record<string, { running: number; free: number }>> }
export interface ScalePlan { readonly requests: RequestRow[]; readonly state: ScaleState; readonly lanes: LaneDemand[] }

const p50 = (xs: number[]): number | null => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]!; };

/** Estimated run minutes of a kind: p50 of its last est_window done runs (start → end), else est_default_min. */
export function estMinutes(jobs: readonly Job[], kind: string, policy: CapacityPolicy): number {
  const runs = jobs.filter((j) => j.kind === kind && j.status === 'done' && j.startedAt && j.endedAt)
    .sort((a, b) => (a.endedAt ?? '').localeCompare(b.endedAt ?? '')).slice(-policy.estWindow)
    .map((j) => (Date.parse(j.endedAt!) - Date.parse(j.startedAt!)) / MIN).filter((m) => Number.isFinite(m) && m > 0);
  return p50(runs) ?? policy.estDefaultMin[kind] ?? 10; // not-policy: last resort when a kind has neither history nor a default row
}

/** «The hosts that have it are busy» and «no host has it» call for different repairs. */
function capableLine(zero?: Readonly<Record<string, number>>): string {
  if (!zero) return '';
  const rows = Object.entries(zero).sort((a, b) => b[1] - a[1]), n = rows.reduce((sum, r) => sum + r[1], 0);
  return n ? ` · ${n} host(s) have it, none has room: ${rows.map(([why, count]) => `${why} ${count}`).join(', ')}` : ' · no host has it';
}

/**
 * Desk tick (pure): per capability pool (tagged kinds needing the same host tags) and shared untagged lane pool, need =
 * ceil(Σ uncovered queued slot-minutes / remaining window) − free room. Over (need > 0) for scale_up_after_min →
 * one scale-up of min(need, step_max_slots). Empty (no queued, no running) for scale_down_idle_min with held leases at least
 * min_lease_min old → one scale-down of those leases (≤ step_max_slots). Same lane: one request per cooldown_min · never while
 * one is unanswered and not expired. Cap-bound (a lane cap leaves no more room than the hosts already give: capRoom ≤ hostRoom)
 * → no scale-up — new hosts could not run anything — the lane reports `capBound` and the cap signal instead; a scale-up never
 * asks for more slots than the cap can still feed (capRoom − hostRoom). A queued tagged kind with no matching room
 * requests capable hosts immediately, subject to the same lane cap, pending-request and cooldown limits.
 */
export function planScale(i: { jobs: readonly Job[]; kinds: JobKinds; policy: CapacityPolicy; room: Readonly<Record<string, number>>; rows: readonly CapRow[]; state: ScaleState; nowMs: number; by?: string; scaleSlotsMax?: number;
  roomZero?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** Why the hosts that carry a tagged kind's tags are closed (reason → hosts). */ kindRoomZero?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** Host room per lane before any lane cap (free host slots less desk runners). */ hostRoom?: Readonly<Record<string, number>>;
  /** Capability-filtered free slots by kind, before applying the shared lane cap. */
  kindHostRoom?: Readonly<Record<string, number>>;
  /** Per tagged kind: why the hosts that have its capability give no room (why → hosts) · {} = no host has it. */
  kindZero?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** Eligible free slots per host for each tagged kind. */
  kindHostFree?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** Lane cap room per lane (cap − in-flight) · absent/null = no cap (host room alone bounds the lane). */ capRoom?: Readonly<Record<string, number | null>>;
  /** DESK-ROOM-AVOID-HONEST: free slots per host per lane (dispatchLaneRoom.free) — room on a host every queued job avoids is not room. */
  laneHostFree?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** HELD-CHECK-IS-NOT-NEED (12-24 21:56: 54 of the 55 checks in line waited for a land hold, 4 places stood free, and the desk had asked
   *  for servers for 800 minutes): the pull requests with a land hold. Their check runs on no server, so it is no need. */ held?: ReadonlySet<number> }): ScalePlan {
  const { policy, nowMs: now } = i;
  const limit = Number.isFinite(i.scaleSlotsMax) ? Math.max(0, Math.floor(i.scaleSlotsMax!)) : Infinity;
  const windowMs = policy.runningWindowMin * MIN;
  const by = i.by ?? 'GATE-DESK';
  const roomRow = latestRoom(i.rows);
  const lanes = [...new Set([...[...i.kinds.kinds.values()].filter((k) => k.wired && k.room !== 'requester').map((k) => k.lane), ...Object.keys(roomRow?.lanes ?? {})])].sort();
  const pending = unanswered(i.rows).filter((r) => Date.parse(r.expiresAt) > now);
  const lastAt = (lane: string) => Math.max(-Infinity, ...i.rows.filter((r): r is RequestRow => r.type === 'request' && r.lane === lane).map((r) => Date.parse(r.at)));
  const requests: RequestRow[] = []; const out: LaneDemand[] = []; const mem: Record<string, LaneMemory> = {};
  // DESK-SCALE-CAPABILITY-POOL (12-15 12:5x KST: e4-evidence ⊕ sim-scene both need capability:userns — ONE pool of 2 spots × 2
  // slots. Each kind counted that whole pool as its own room and only the first kind asked: «e4-evidence +1» while sim-scene,
  // 120 queued · oldest 305 min, read «over · waiting answer» behind it every tick — its demand never reached the guardian or the
  // spot fleet). Tagged kinds that need the same host tags share one demand group: Σ load ⊕ Σ running against the pool's room once,
  // one ask sized for the whole pool. Each member keeps its own breakdown row (its numbers · the pool's action).
  const poolAction = new Map<string, string>();
  const groups = lanes.flatMap((lane): Array<{ lane: string; kind?: JobKind; taggedRoom?: number; kindsIn: JobKind[]; member?: true }> => {
    const laneKinds = [...i.kinds.kinds.values()].filter((k) => k.lane === lane);
    const tagged = laneKinds.filter((k) => i.kindHostRoom?.[k.id] !== undefined);
    const untagged = laneKinds.filter((k) => !tagged.includes(k));
    const pools = new Map<string, JobKind[]>();
    for (const k of tagged) { const sig = `${k.requiredHostTag ?? ''}\u0000${k.excludedHostTag ?? ''}`; pools.set(sig, [...(pools.get(sig) ?? []), k]); }
    return [
      ...[...pools.values()].flatMap((members) => [
        { lane, kind: members[0]!, taggedRoom: Math.max(...members.map((k) => i.kindHostRoom![k.id]!)), kindsIn: members },
        ...(members.length > 1 ? members.map((kind) => ({ lane, kind, taggedRoom: i.kindHostRoom![kind.id], kindsIn: [kind], member: true as const })) : []),
      ]),
      { lane, kindsIn: untagged },
      ...(i.kindHostRoom ? untagged.filter((k) => k.wired && k.room === 'lane')
        .map((kind) => ({ lane, kind, kindsIn: [kind] })) : []),
    ];
  });
  for (const { lane, kind, taggedRoom, kindsIn, member } of groups) {
    const pool = taggedRoom !== undefined && !member && kindsIn.length > 1;
    const key = pool ? `${lane}:${kindsIn.map((k) => k.id).join('+')}` : kind ? `${lane}:${kind.id}` : lane;
    const kindIds = new Set(kindsIn.map((k) => k.id));
    const queuedJobs: Job[] = [];
    let heldWaiting = 0, backgroundWaiting = 0;
    const active = new Map<string, number>();
    let activeSlots = 0;
    let occupiedSlotMs = 0;
    for (const job of i.jobs) {
      const kind = i.kinds.kinds.get(job.kind);
      if (!kind || !kindIds.has(kind.id)) continue;
      if (job.status === 'queued') { if (kind.backgroundMax) backgroundWaiting += 1; else if (i.held && heldWaitsWhy(job, i.kinds, i.held)) heldWaiting += 1; else queuedJobs.push(job); }
      if (job.status === 'running') {
        activeSlots += kind.slots;
        active.set(kind.id, (active.get(kind.id) ?? 0) + 1);
      }
      if (!job.startedAt || !job.endedAt) continue;
      const start = Math.max(now - windowMs, Date.parse(job.startedAt));
      const end = Math.min(now, Date.parse(job.endedAt));
      if (end > start) occupiedSlotMs += (end - start) * kind.slots;
    }
    const running = Math.max(activeSlots, occupiedSlotMs / windowMs);
    let load = 0; let estMax = 0; let targetMin = Infinity;
    for (const k of kindsIn) {
      const q = queuedJobs.filter((j) => j.kind === k.id);
      if (!q.length) continue;
      const est = estMinutes(i.jobs, k.id, policy); const target = policy.targetWaitMin[k.id] ?? policy.scaleDownIdleMin;
      // Past deadline, allow one run.
      const age = q.reduce((max, j) => Math.max(max, (now - Date.parse(j.queuedAt)) / MIN || 0), 0);
      const window = Math.max(Math.min(est, target), target - age);
      // Busy slots are absent from free room. Credit only whole follow-up runs
      // they can finish after the current run within this kind's remaining window.
      const covered = (active.get(k.id) ?? 0) * Math.max(0, Math.floor(window / est) - 1);
      load += (Math.max(0, q.length - covered) * est * k.slots) / window;
      estMax = Math.max(estMax, est); targetMin = Math.min(targetMin, target);
    }
    const capLeft = i.capRoom?.[lane];
    // DESK-ROOM-AVOID-HONEST (12-16 15:57–16:05 KST: pregate «room 17 · need −17 → steady» while 3 p0 jobs waited «avoid-only-room»
    // — the room was 9 spot hosts ⊕ minim5 the jobs avoided, msb1 the only usable host · no ask ever reached the guardian): a host
    // counts as room only when some queued job of the group may take it now (the same avoid rule dispatch reads — jobAvoidNow).
    const hostFree = taggedRoom === undefined ? i.laneHostFree?.[lane] : undefined;
    const taggedFree = taggedRoom !== undefined ? i.kindHostFree : undefined;
    const hasTaggedFree = taggedFree && kindsIn.every((k) => taggedFree[k.id] !== undefined);
    const groupFree = hostFree ?? (hasTaggedFree
      ? Object.fromEntries(kindsIn.flatMap((k) => Object.entries(taggedFree[k.id]!)))
      : undefined);
    const usable = queuedJobs.length && groupFree
      ? Object.entries(groupFree)
        .reduce((sum, [host, free]) => sum + (queuedJobs.some((job) =>
          (hostFree || taggedFree?.[job.kind]?.[host] !== undefined)
          && !jobAvoidNow(job, i.kinds.desk, now).avoid.has(host)) ? free : 0), 0)
      : Infinity;
    const hostRoomRaw = taggedRoom ?? i.hostRoom?.[lane];
    const hostRoom = typeof hostRoomRaw === 'number' ? Math.min(hostRoomRaw, usable) : hostRoomRaw;
    const roomRaw = taggedRoom === undefined ? i.room[lane] ?? 0 : Math.min(taggedRoom, capLeft ?? Infinity);
    const room = Math.min(roomRaw, usable);
    const avoidedRoom = roomRaw - room;
    const needSlots = Math.min(limit, Math.ceil(load) - room);
    // Blocked only when capable hosts cannot cover the queue: none running, or need still > 0. Capable hosts already busy
    // with need ≤ 0 is a normal wait — it must not skip scale_up_after_min and buy a paid host.
    const capabilityBlocked = limit > 0 && !!kind?.requiredHostTag && queuedJobs.length > 0 && taggedRoom === 0 && (needSlots > 0 || running === 0);
    const oldest = queuedJobs.reduce((m, j) => Math.max(m, (now - Date.parse(j.queuedAt)) / MIN), 0);
    const over = needSlots > 0; const empty = queuedJobs.length === 0 && running === 0;
    const laneIdle = empty && !kind && !i.jobs.some((j) =>
      i.kinds.kinds.get(j.kind)?.lane === lane && !kindIds.has(j.kind)
      && (j.status === 'queued' || j.status === 'running' || (!!j.startedAt && !!j.endedAt && Date.parse(j.endedAt) > now - windowMs)));
    // a pool born on deploy keeps its members' earliest over-since (the ask is not delayed scale_up_after_min again)
    const memberPrev = pool ? kindsIn.map((k) => i.state.lanes[`${lane}:${k.id}`]?.overSince).filter((t): t is number => typeof t === 'number') : [];
    const prev = i.state.lanes[key] ?? { overSince: memberPrev.length ? Math.min(...memberPrev) : null, emptySince: null };
    // A wall-clock rollback must not leave hysteresis anchored in the future indefinitely.
    const m: LaneMemory = { overSince: over ? Math.min(prev.overSince ?? now, now) : null, emptySince: laneIdle ? Math.min(prev.emptySince ?? now, now) : null };
    const eligibleHosts = Object.entries(groupFree ?? {}).filter(([host, free]) => free > 0 && queuedJobs.some(job => (hostFree || taggedFree?.[job.kind]?.[host] !== undefined) && !jobAvoidNow(job, i.kinds.desk, now).avoid.has(host))).map(([host]) => host);
    const reason: ScaleReason = { ...(heldWaiting ? { heldWaiting } : {}), ...(backgroundWaiting ? { backgroundWaiting } : {}), eligibleHosts, hostRoom, capRoom: capLeft, roomZero: kind ? i.kindRoomZero?.[kind.id] ?? i.roomZero?.[lane] : i.roomZero?.[lane], queued: queuedJobs.length, oldestAgeMin: Math.round(oldest * 10) / 10, estMin: Math.round(estMax * 10) / 10, targetMin: Number.isFinite(targetMin) ? targetMin : 0, running, room, needSlots, requiredSlots: Math.ceil(load + activeSlots), ...(avoidedRoom > 0 ? { avoidedRoom } : {}) };
    const held = (roomRow?.lanes[lane] ?? []);
    const heldSlots = held.reduce((s, h) => s + h.slots, 0);
    const busy = [...pending, ...requests].some((r) => r.lane === lane);
    const cooled = now - lastAt(lane) >= policy.cooldownMin * MIN;
    const headroom = typeof capLeft === 'number' && typeof hostRoom === 'number' ? capLeft - hostRoom : null; // slots new hosts could still feed
    const capBound = (over || capabilityBlocked) && headroom !== null && headroom <= 0;
    let action = over ? 'over' : empty ? 'empty' : 'steady';
    if (avoidedRoom > 0) action += ` · avoid-only room ${avoidedRoom}`;
    const requestKind = lane === 'test-run' && (i.roomZero?.[lane]?.['lease-held'] ?? 0) > 0 ? 'reallocate' as const : 'scale-up' as const;
    const base = { v: 1 as const, at: iso(now), by, lane, reason, ttlMin: policy.requestTtlMin, expiresAt: iso(now + policy.requestTtlMin * MIN) };
    if (kind && (taggedRoom === undefined || member)) {
      // Untagged kinds share the lane pool · a capability pool's members share its ask. Their breakdown makes no extra request.
      if (queuedJobs.length || running || backgroundWaiting) out.push({ lane, jobKind: kind.id, ...reason, over, empty, held: heldSlots, action: member ? poolAction.get(kind.id) ?? action : action });
      continue;
    }
    mem[key] = m;
    // the pool's ask names the members that wait (all of them when none does) — one kind = its own id, as before
    const waitingIds = kindsIn.filter((k) => queuedJobs.some((j) => j.kind === k.id)).map((k) => k.id);
    const askKind = kindsIn.length > 1 ? (waitingIds.length ? waitingIds : kindsIn.map((k) => k.id)).join('+') : kind?.id;
    // A full step of pregate pressure confirmed on the next tick need not wait out the normal blip filter.
    const urgentPregate = lane === 'pregate' && needSlots >= policy.stepMaxSlots
      && prev.overSince !== null && now > prev.overSince;
    // DESK-ASK-WHEN-SHORT (12-23): a slot is free for a moment between two passes. needSlots is what is missing after the room is used,
    // so a need larger than the room is a shortage of hosts, not a slow pass (216 queued, 27 missing, 3 free: no ask for an hour).
    // Confirmed urgent pregate demand must still reach guardian facts; spare room alone is not proof of underfill.
    // Once scale-up is refused, use the existing room/recovery path instead of repeating that request.
    const refusedWithRoom = room > 0 && i.rows.some(r => r.type === 'response' && r.decision === 'refused'
      && i.rows.some(q => q.type === 'request' && q.id === r.requestId && q.lane === lane && q.kind === 'scale-up'));
    if (kind && capabilityBlocked) {
      // 12-22: «blocked on capability» read as «no host has it» while every capable host was only full. Say why those hosts are closed.
      const closed = Object.entries(i.kindRoomZero?.[kind.id] ?? {}).map(([why, n]) => `${why} ${n}`).join(' · ');
      const capDetail = capableLine(i.kindZero?.[kind.id]);
      action = closed ? `${askKind}: no room for ${kind.requiredHostTag} (its hosts: ${closed}) · ${reason.queued} queued${capDetail}`
        : `${askKind}: blocked on capability ${kind.requiredHostTag} · ${reason.queued} queued${capDetail}`;
      if (!busy && cooled && !capBound && room <= 0) {
        const slots = Math.min(Math.max(Math.min(...kindsIn.map((k) => k.slots)), Math.ceil(needSlots)), policy.stepMaxSlots, limit, headroom ?? Infinity);
        requests.push({ ...base, id: rid('request', now, `${lane}-up`), type: 'request', kind: requestKind, slots,
          jobKind: askKind, requiredHostTag: kind.requiredHostTag, excludedHostTag: kind.excludedHostTag, why: requestKind === 'reallocate' ? `lease-held: reallocate existing idle test slots · ${action}` : action });
      }
    } else if (over && m.overSince !== null && (urgentPregate || now - m.overSince >= policy.scaleUpAfterMin * MIN)) {
      if (capBound) action = `over · cap-bound (cap room ${capLeft} ≤ host room ${hostRoom}) · raise the stage-slots cap, not hosts`;
      else if (room > 0 && needSlots <= room && (!urgentPregate || refusedWithRoom)) action = 'over · dispatcher underfill with usable room';
      else if (busy) action = 'over · waiting answer';
      else if (!cooled) action = 'over · cooldown';
      else {
        const slots = Math.min(Math.ceil(needSlots), policy.stepMaxSlots, limit, headroom ?? Infinity);
        requests.push({ ...base, id: rid('request', now, `${lane}-up`), type: 'request', kind: requestKind, slots,
          ...(kind ? { jobKind: askKind, requiredHostTag: kind.requiredHostTag, excludedHostTag: kind.excludedHostTag } : {}),
          why: requestKind === 'reallocate' ? 'lease-held: reallocate existing idle test slots before a paid host' : `대기 목표 초과 ${Math.round((now - m.overSince) / MIN)}분 지속 · 줄 ${reason.queued} · 예상 ${reason.estMin}분 · 목표 ${reason.targetMin}분 · room ${room} · 실행 ${running} → +${slots}` });
        action = `${requestKind} +${slots}`;
      }
    } else if (laneIdle && heldSlots > 0 && m.emptySince !== null && now - m.emptySince >= policy.scaleDownIdleMin * MIN) {
      const old = held.filter((h) => now - Date.parse(h.grantedAt) >= policy.minLeaseMin * MIN);
      const pick: RoomEntry[] = []; let s = 0;
      for (const h of old) { if (s + h.slots > policy.stepMaxSlots && pick.length) break; pick.push(h); s += h.slots; }
      if (!pick.length) action = 'empty · lease too young';
      else if (busy) action = 'empty · waiting answer';
      else if (!cooled) action = 'empty · cooldown';
      else {
        requests.push({ ...base, id: rid('request', now, `${lane}-down`), type: 'request', kind: 'scale-down', slots: s, leaseIds: pick.map((h) => h.leaseId),
          why: `빈 줄 ${Math.round((now - m.emptySince) / MIN)}분 · 임대 ${pick.map((h) => h.leaseId).join(',')} ≥ ${policy.minLeaseMin}분 → −${s}` });
        action = `scale-down −${s}`;
      }
    }
    if (pool) { for (const k of kindsIn) poolAction.set(k.id, action); continue; } // the members' rows carry it
    if (kind && !queuedJobs.length && !running) continue;
    out.push({ lane, ...(kind ? { jobKind: kind.id } : {}), ...reason, over, empty, held: heldSlots, action, ...(headroom !== null ? { capBound } : {}) });
  }
  return { requests, state: { lanes: mem }, lanes: out };
}

// ── guardian side: requests → responses (signed plan cap ⊕ budget ⊕ flap cooldown) → leases → room ──────────────────────
export interface LeaseCandidate { readonly host: string; readonly lanes: readonly string[]; readonly ratePerHourUsd: number; readonly tags?: readonly string[] }
export interface LeaseFact { readonly id: string; readonly host: string; readonly state: 'requested' | 'active' | 'draining' | 'stopped' | 'failed'; readonly at: string; readonly endsAt?: string | null }
export interface CapacityPorts {
  /** Ask the lease graph for one host (it starts / readies / registers it) → lease id · throws when it cannot. */
  requestLease(host: string, ttlMin: number, reason: string): string;
  /** Hand a lease back (requester done → the lease graph drains and stops it). */
  releaseLease(leaseId: string): void;
  /** One card to the L0 (deduped by key by the card kit) → its outcome line. */
  card(key: string, detail: string): string;
}
export interface CapacityInput {
  readonly rows: readonly CapRow[];
  readonly policy: CapacityPolicy;
  readonly nowMs: number;
  readonly candidates: readonly LeaseCandidate[];
  /** Active registry facts for the guardian's spot fleet, separate from on-demand lease candidates. */
  readonly spots?: { hosts: readonly HostFact[]; gate: ReturnType<typeof liveReadinessGate>; roles: ReadonlyMap<string, string> };
  /** Eligible paid hosts for each lane before applying the RES catalog and hold filters. */
  readonly paidHostCounts?: ReadonlyMap<string, number>;
  /** Every lease the lease graph knows (state · host · when it changed). */
  readonly leases: readonly LeaseFact[];
  /** Host come-up failures (failed leases ⊕ failed ready checks) with their time. */
  readonly failures: ReadonlyArray<{ readonly host: string; readonly at: string }>;
  /** This month's estimated spend and the human cap (graphs/policies/res-budget.yaml) — cap null = unknown → refuse. */
  readonly spend: { readonly estKrw: number; readonly capKrw: number | null; readonly usdKrw: number | null };
  /** The newest SIGNED resource plan's cap on the desk's leased slots in the phase in force · null = no signed plan. */
  readonly planCapSlots: number | null;
  readonly by?: string;
}
export interface CapacityDecision { readonly rows: CapRow[]; readonly responses: ResponseRow[]; readonly cooldowns: CooldownRow[]; readonly room: RoomRow }

/** Hosts in flap cooldown now: ≥ fails_max come-up failures inside window_min, the last one less than cooldown_min ago. */
export function flapCooldowns(failures: CapacityInput['failures'], flap: FlapPolicy, nowMs: number): Map<string, { fails: number; until: number }> {
  const by = new Map<string, number[]>();
  for (const f of failures) { const t = Date.parse(f.at); if (Number.isFinite(t) && t <= nowMs && nowMs - t <= flap.windowMin * MIN) by.set(f.host, [...(by.get(f.host) ?? []), t]); }
  const out = new Map<string, { fails: number; until: number }>();
  for (const [host, ts] of by) {
    if (ts.length < flap.failsMax) continue;
    const until = Math.max(...ts) + flap.cooldownMin * MIN;
    if (until > nowMs) out.set(host, { fails: ts.length, until });
  }
  return out;
}

type RefusalClass = 'lease-held' | 'spot-held-readiness' | 'no-spot-ready' | 'budget' | 'catalog-empty';

export function emptyPoolReason(req: Pick<RequestRow, 'lane' | 'requiredHostTag' | 'excludedHostTag'>, spots: CapacityInput['spots'], paid: number | undefined,
  budgetBlocked: boolean): { cls: RefusalClass; detail: string } {
  const held: string[] = [];
  const role = spots?.roles.get(req.lane);
  let ready = false;
  if (spots && role) for (const f of spots.hosts) {
    const relay = spots.gate.done ? onboardKindOf(f, spots.gate.done).kind === 'relay' : f.preemptible;
    if (!relay || !(isRoutePurpose(req.lane) ? servesPurpose(f.roles, req.lane) : f.roles.some(r => r === role)) || !matchesHostTags(req, f.tags)) continue;
    if (registryBlock(f, req.lane) || healthBlock(f)) continue;
    const block = readinessBlocks(f, req.lane, spots.gate.policy, spots.gate.done);
    if (!block) { ready = true; continue; }
    const reason = readinessCurrent(f)?.reason;
    held.push(`${f.host} (${block}${reason ? ' · ' + reason : ''})`);
  }
  if (held.length) return { cls: 'spot-held-readiness', detail: `${held.length} held · ${held.join(' · ')}` };
  if (budgetBlocked) return { cls: 'budget', detail: 'monthly budget unavailable or exhausted' };
  if (role && !ready && paid === undefined) return { cls: 'no-spot-ready', detail: 'paid pool unknown' };
  if (role && !ready && paid !== undefined && paid > 0) return { cls: 'no-spot-ready', detail: 'guardian can read the ask via deskAsk' };
  return { cls: 'catalog-empty', detail: 'no free matching lease candidate' };
}

const day = (at: string) => new Date(Date.parse(at) + 9 * 60 * MIN).toISOString().slice(0, 10); // KST
function readinessCard(history: readonly CapRow[], lane: string, at: string, after: number, why: string, ports: CapacityPorts) {
  const cardKey = `gate-desk:${lane}:spot-held-readiness:${day(at)}`;
  let streak = 1;
  for (let k = history.length - 1; k >= 0 && streak < after; k--) {
    const r = history[k]!;
    if (r.type !== 'response' || r.lane !== lane) continue;
    if (r.requestKind !== 'scale-up' || r.refusalClass !== 'spot-held-readiness') break;
    streak++;
  }
  if (streak < after || history.some(r => r.type === 'response' && r.cardKey === cardKey)) return {};
  return { cardKey, card: ports.card(cardKey, `${lane} scale-up refused at least ${after} times · ${why}`) };
}

const LIVE = new Set(['requested', 'active', 'draining']);
/**
 * Guardian pulse (pure ⊕ ports): answer every unanswered request once — expired · scale-up (signed plan cap → candidate hosts not
 * leased and not cooling down, cheapest first → the monthly budget, partial when only some fit → lease each host) · scale-down
 * (release the named leases that are still live) — then one room row of the desk's live leases per lane.
 */
export function decideCapacity(i: CapacityInput, ports: CapacityPorts): CapacityDecision {
  const { policy, nowMs: now } = i;
  const by = i.by ?? 'GUARDIAN';
  const at = iso(now);
  const rows: CapRow[] = []; const responses: ResponseRow[] = []; const cooldowns: CooldownRow[] = [];
  const leaseOf = new Map(i.leases.map((l) => [l.id, l]));
  // the desk's grants so far: approved / partial scale-up leases, minus those released by a scale-down
  const grants: Array<{ lane: string; leaseId: string; host: string; at: string }> = [];
  for (const r of i.rows) if (r.type === 'response' && r.requestKind === 'scale-up' && (r.decision === 'approved' || r.decision === 'partial')) r.leaseIds.forEach((id, k) => grants.push({ lane: r.lane, leaseId: id, host: r.hosts[k] ?? '', at: r.at }));
  const released = new Set(i.rows.flatMap((r) => (r.type === 'response' && r.requestKind === 'scale-down' ? r.leaseIds : [])));
  const fresh = new Set<string>(); // leases written in THIS pulse (not in i.leases yet) count as requested
  const liveGrant = (g: { leaseId: string }) => !released.has(g.leaseId) && (fresh.has(g.leaseId) || LIVE.has(leaseOf.get(g.leaseId)?.state ?? 'stopped'));
  const cool = flapCooldowns(i.failures, policy.flap, now);
  const noted = new Set(i.rows.filter((r): r is CooldownRow => r.type === 'cooldown').map((r) => `${r.host}@${r.until}`));
  for (const [host, c] of cool) {
    const key = `${host}@${iso(c.until)}`;
    if (noted.has(key)) continue;
    const row: CooldownRow = { v: 1, id: rid('cooldown', now, host), type: 'cooldown', at, by, host, fails: c.fails, until: iso(c.until), why: `준비 실패 ${c.fails}회(${policy.flap.windowMin}분 안) → ${policy.flap.cooldownMin}분 쿨다운 — 깜빡임 방지` };
    rows.push(row); cooldowns.push(row);
  }
  const answer = (req: RequestRow, decision: ResponseRow['decision'], why: string, extra: Partial<Pick<ResponseRow, 'grantedSlots' | 'hosts' | 'leaseIds' | 'costEstKrw' | 'card' | 'cardKey' | 'refusalClass' | 'noCandidateNeed'>> = {}) => {
    const row: ResponseRow = { v: 1, id: rid('response', now, req.id.slice(-12)), type: 'response', at, by, why, requestId: req.id, requestKind: req.kind, lane: req.lane, decision,
      grantedSlots: extra.grantedSlots ?? 0, hosts: extra.hosts ?? [], leaseIds: extra.leaseIds ?? [], costEstKrw: extra.costEstKrw ?? 0, ...extra };
    rows.push(row); responses.push(row);
  };
  let spentKrw = i.spend.estKrw;
  for (const req of unanswered(i.rows)) {
    if (Date.parse(req.expiresAt) <= now) { answer(req, 'expired', `응답 없이 ${req.ttlMin}분 지남 — 스스로 만료(재요청은 cooldown 뒤)`); continue; }
    if (req.kind === 'reallocate') {
      answer(req, 'refused', 'lease-held: reclaim the test-run reserved share before requesting a paid host; inspect host leases and stage-slots.yaml test_run.reserved_share', { refusalClass: 'lease-held' });
      continue;
    }
    if (req.kind === 'scale-down') {
      const ids = (req.leaseIds ?? []).filter((id) => grants.some((g) => g.leaseId === id && g.lane === req.lane && liveGrant(g)));
      const done: string[] = []; const hosts: string[] = [];
      for (const id of ids) { try { ports.releaseLease(id); done.push(id); hosts.push(grants.find((g) => g.leaseId === id)!.host); released.add(id); } catch { /* the next pulse retries through a new request */ } }
      if (!done.length) answer(req, 'refused', `반납할 살아 있는 임대 없음(${(req.leaseIds ?? []).join(',') || '-'})`);
      else answer(req, done.length === ids.length ? 'approved' : 'partial', `반납 ${done.join(',')} — 빈 줄 · 임대 ≥ ${policy.minLeaseMin}분`, { grantedSlots: done.length * policy.slotsPerHost, hosts, leaseIds: done });
      continue;
    }
    if (i.planCapSlots === null) { answer(req, 'refused', '서명된 자원 계획 없음(RES-PLANNER → 수호자 서명) — room 안에서만 돈다'); continue; }
    const heldSlots = grants.filter(liveGrant).length * policy.slotsPerHost;
    const allowed = Math.min(req.slots, i.planCapSlots - heldSlots);
    if (allowed <= 0) { answer(req, 'refused', `서명 계획 상한 ${i.planCapSlots}슬롯 도달(임대 ${heldSlots}) — room 안에서만 돈다`); continue; }
    const busyHosts = new Set(i.leases.filter((l) => LIVE.has(l.state)).map((l) => l.host));
    const laneCandidates = i.candidates.filter((c) => c.lanes.includes(req.lane) && matchesHostTags(req, c.tags));
    const pool = laneCandidates.filter((c) => !busyHosts.has(c.host) && !cool.has(c.host))
      .sort((a, b) => a.ratePerHourUsd - b.ratePerHourUsd || a.host.localeCompare(b.host));
    const wantHosts = Math.ceil(allowed / policy.slotsPerHost);
    if (!pool.length) {
      const cooling = laneCandidates.filter((c) => cool.has(c.host)).map((c) => `${c.host}(쿨다운 ~${iso(cool.get(c.host)!.until).slice(11, 16)}Z)`);
      const leased = laneCandidates.filter((c) => busyHosts.has(c.host)).length;
      const paid = i.paidHostCounts?.get(req.lane);
      const facts = paid === undefined ? '' : ` · 목적별 유료 호스트 ${paid}`;
      const { cls, detail } = emptyPoolReason(req, i.spots, paid,
        i.spend.capKrw === null || i.spend.usdKrw === null || spentKrw >= i.spend.capKrw);
      const why = `빈 후보 호스트 없음${facts} · 카탈로그·보류 검사 통과 ${laneCandidates.length} · 활성 임대 ${leased}${cooling.length ? ` · ${cooling.join(', ')}` : ''} · ${cls} · ${detail}`;
      const escalation = cls === 'spot-held-readiness' ? readinessCard([...i.rows, ...responses], req.lane, at, policy.refusalCardAfter, why, ports) : {};
      answer(req, 'refused', why, { noCandidateNeed: req.reason.needSlots, refusalClass: cls, ...escalation }); continue;
    }
    if (i.spend.capKrw === null || i.spend.usdKrw === null) { answer(req, 'refused', '예산 상한 모름(graphs/policies/res-budget.yaml) — 유료 임대 안 함 · budget', { refusalClass: 'budget' }); continue; }
    const hoursOf = policy.leaseTtlMin / 60;
    const fit: LeaseCandidate[] = []; let cost = 0;
    for (const c of pool) {
      if (fit.length >= wantHosts) break;
      const add = Math.round(c.ratePerHourUsd * hoursOf * i.spend.usdKrw);
      if (spentKrw + cost + add > i.spend.capKrw) break;
      fit.push(c); cost += add;
    }
    if (!fit.length) {
      const key = `gate-desk-budget:${req.lane}:${at.slice(0, 7)}`;
      const card = ports.card(key, `[수호자 · 게이트 접수처 증설 거부] ${req.lane} +${req.slots}슬롯 — 이번 달 추정 ₩${spentKrw.toLocaleString('en-US')} + 임대 ₩${Math.round(pool[0]!.ratePerHourUsd * hoursOf * i.spend.usdKrw).toLocaleString('en-US')} > 상한 ₩${i.spend.capKrw.toLocaleString('en-US')} · room 안에서만 돈다(유실 0 · 대기 유지) · 상한 변경 = 사람(res-budget.yaml)`);
      answer(req, 'refused', `월 예산 상한 ₩${i.spend.capKrw.toLocaleString('en-US')} 초과(추정 ₩${spentKrw.toLocaleString('en-US')}) · budget`, { card, refusalClass: 'budget' }); continue;
    }
    const hosts: string[] = []; const leaseIds: string[] = [];
    for (const c of fit) {
      try { leaseIds.push(ports.requestLease(c.host, policy.leaseTtlMin, `GATE-DESK ${req.lane} 증설 ${req.id}`)); hosts.push(c.host); } catch { /* that host's lease could not be written — the others still go */ }
    }
    if (!hosts.length) { answer(req, 'refused', `임대 쓰기 실패(${fit.map((c) => c.host).join(',')})`); continue; }
    const granted = Math.min(allowed, hosts.length * policy.slotsPerHost);
    const usedKrw = fit.filter((c) => hosts.includes(c.host)).reduce((s, c) => s + Math.round(c.ratePerHourUsd * hoursOf * i.spend.usdKrw!), 0);
    spentKrw += usedKrw;
    for (const [k, id] of leaseIds.entries()) { grants.push({ lane: req.lane, leaseId: id, host: hosts[k]!, at }); fresh.add(id); }
    answer(req, granted >= req.slots ? 'approved' : 'partial', `임대 ${hosts.join(',')} · ${policy.leaseTtlMin}분 · 서명 상한 ${i.planCapSlots} 안${granted < req.slots ? ` · 요청 ${req.slots} 중 ${granted}` : ''}`, { grantedSlots: granted, hosts, leaseIds, costEstKrw: usedKrw });
  }
  // room: the desk's live leases per lane (requested leases are not room yet — the lease graph readies them first)
  const lanes: Record<string, RoomEntry[]> = {};
  for (const g of grants) {
    if (!liveGrant(g)) continue;
    const l = leaseOf.get(g.leaseId);
    (lanes[g.lane] ??= []).push({ host: g.host, slots: policy.slotsPerHost, freeSlots: l?.state === 'active' ? policy.slotsPerHost : 0, leaseId: g.leaseId, grantedAt: g.at, expiresAt: l?.endsAt ?? null });
  }
  const room: RoomRow = { v: 1, id: rid('room', now, 'all'), type: 'room', at, by, why: `임대 ${Object.values(lanes).flat().length} · 활성 슬롯 ${Object.values(lanes).flat().reduce((s, e) => s + e.freeSlots, 0)}`, lanes };
  rows.push(room);
  return { rows, responses, cooldowns, room };
}

/** Pure: the room the desk adds to the guardian's stage-slots room for a lane — active leased hosts not already in it. */
export function leasedRoom(room: RoomRow | null, lane: string, already: ReadonlySet<string>): Array<{ host: string; free: number }> {
  return (room?.lanes[lane] ?? []).filter((e) => e.freeSlots > 0 && !already.has(e.host)).map((e) => ({ host: e.host, free: e.freeSlots }));
}
