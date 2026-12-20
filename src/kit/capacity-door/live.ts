// GUARDIAN-CAPACITY-DOOR — the live ports of the capacity door (kit/capacity-door/index.ts) on the ONE resource ledger:
//   rooms   = RES slot-capacity-policy ceiling (kind = the policy's request.kind) − the gate pool's member count per host
//   lease   = requestGuardianHostLease (idempotent by requestId — the same mail asks the same lease)
//   admit   = replaceResourcePool CAS on the gate pool: «before» is the pool as it stood when the lease was first granted, so a
//             retried admission of the same lease is a no-op (the CAS replay branch) and never adds the slots twice
//   receipt = one res-decision row (source res-tab · actor guardian.capacity-door · ref = the door key) — an actual decision with
//             no pairId, so the RES shadow report does not count it as a guardian-only «would»
//   status  = gate pool per host (used/ceiling) ⊕ active slot / guardian host leases ⊕ the caller's extra lines (the pulse world)
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { machinePoolCapacity, type MachinePoolDeclaration } from '../../resource-ledger/machine-pool-inventory.js';
import {
  activeResourcePools, endGuardianHostLease, guardianHostLeaseRecords, latestSlotCapacityPolicy, readResourceLedger, recordResDecision,
  replaceResourcePool, requestGuardianHostLease, resourceLedgerPath, slotLeaseRecords, SLOT_LEASE_KINDS,
  type ResourceLedgerEvent, type SlotLeaseKind,
} from '../../resource-ledger/resource-ledger.js';
import { reviewHostBound } from '../review-host-caps/index.js';
import { liveReviewHostCapsInputs, liveSetReviewHostCap, type ReviewHostCapsInputs } from '../review-host-caps/live.js';
import { setOpsValue, showRows } from '../ops-values/live.js';
import { liveLease, loadLeasesStrict, mintLeaseId, resRoot, saveLeases, withLeaseLock, type Lease } from '../../res-graphs/burst.js';
import { seatStateRoot } from '../../seat/seat-identity.js';
import { parseCapacityDoorPolicy, type AdmitResult, type CapacityDoorPolicy, type CapacityDoorPorts, type DoorReceipt, type HostRoom } from './index.js';

export const capacityDoorActor = 'guardian.capacity-door';
const repoRoot = (): string => resolve(import.meta.dir, '../../..');
export const capacityDoorPolicyPath = (root = repoRoot()): string => join(root, 'graphs', 'policies', 'guardian-capacity-door.yaml');
export function liveCapacityDoorPolicy(path = capacityDoorPolicyPath()): CapacityDoorPolicy {
  return parseCapacityDoorPolicy(parse(readFileSync(path, 'utf8')));
}

const poolKey = (p: MachinePoolDeclaration): string => `${p.purpose}/${p.fanoutGroupId}`;
const purposePools = (events: readonly ResourceLedgerEvent[], purpose: string): MachinePoolDeclaration[] =>
  activeResourcePools(events).filter(p => p.purpose === purpose).sort((a, b) => a.fanoutGroupId.localeCompare(b.fanoutGroupId));

/** Pure: per host, the RES ceiling for `kind` and the pool's count (hosts with a ceiling row or a pool membership). */
export function roomsFrom(events: readonly ResourceLedgerEvent[], kind: string, purpose: string): HostRoom[] {
  const pools = purposePools(events, purpose);
  const counts = machinePoolCapacity(pools);
  const hosts = new Set<string>([...Object.keys(counts),
    ...events.flatMap(e => e.event === 'slot-capacity-policy' && e.writer === 'RES' && e.policy.kind === kind ? [e.policy.host] : [])]);
  const k = (SLOT_LEASE_KINDS as readonly string[]).includes(kind) ? kind as SlotLeaseKind : null;
  return [...hosts].sort().map(host => ({ host, capacity: (k ? latestSlotCapacityPolicy(events, k, host)?.capacity : undefined) ?? 0,
    used: (counts[host] as Record<string, number> | undefined)?.[purpose] ?? 0 }));
}

/** Pure: the pool replacement that adds `n` slots on `host` to the pool as it stood in `before` (null = no pool of `purpose`). */
export function admittedPool(before: readonly MachinePoolDeclaration[], purpose: string, host: string, n: number): { expected: MachinePoolDeclaration; next: MachinePoolDeclaration } | null {
  const pools = before.filter(p => p.purpose === purpose).sort((a, b) => a.fanoutGroupId.localeCompare(b.fanoutGroupId));
  const expected = pools.find(p => p.members.some(m => m.host === host)) ?? pools[0];
  if (!expected) return null;
  const has = expected.members.some(m => m.host === host);
  const members = has ? expected.members.map(m => m.host === host ? { ...m, count: m.count + n } : m)
    : [...expected.members, { host, count: n, digest: expected.members[0]!.digest, role: 'executor' as const }];
  return { expected, next: { ...expected, members } };
}

export function liveCapacityDoorPorts(p: CapacityDoorPolicy, o: { review?: () => ReviewHostCapsInputs | null; ledger?: string; stateRoot?: string; seatState?: string; now: Date; extraStatus?: () => readonly string[] }): CapacityDoorPorts {
  let review: ReviewHostCapsInputs | null = null;
  const path = o.ledger ?? resourceLedgerPath(o.stateRoot);
  async function increase(key: string, n: number, why: string): Promise<AdmitResult> {
    const view = showRows(o);
    const row = view.rows.find(r => r.key === key);
    if (view.resolved.unreadable || typeof row?.effective !== 'number') throw new Error('operating value unavailable');
    const replayed = row.ledger?.by === 'GUARDIAN' && row.ledger.why === why && row.source === 'ledger';
    const before = row.effective - (replayed ? n : 0), after = before + n;
    if (!replayed) {
      const result = await setOpsValue({ key, value: after, expected: before, by: 'GUARDIAN', why }, o);
      if (!result.ok) throw new Error(result.error);
    }
    return { ok: true, before, after, pool: key, replayed };
  }
  const events = (): ResourceLedgerEvent[] => readResourceLedger(path);
  return {
    findReceipt(key) {
      const row = [...events()].reverse().find((e): e is Extract<ResourceLedgerEvent, { event: 'res-decision' }> =>
        e.event === 'res-decision' && e.row.actor === capacityDoorActor && e.row.ref === key);
      return row ? { key, action: row.row.action, host: row.row.host, decision: row.row.decision === 'allow' ? 'allow' : 'deny', rule: row.row.rule,
        reply: `${row.row.action} ${row.row.host} ${row.row.decision} (${row.row.rule} · ${row.at.slice(11, 16)}Z)` } : null;
    },
    recordReceipt(r: DoorReceipt) {
      recordResDecision({ source: 'res-tab', actor: capacityDoorActor, action: r.action, host: r.host, decision: r.decision, rule: r.rule,
        policyVersion: p.version, ref: r.key }, o.now, path);
    },
    rooms(pool) {
      if (pool.kind !== 'review-slot') return roomsFrom(events(), pool.kind, pool.poolPurpose);
      review = o.review ? o.review() : liveReviewHostCapsInputs(o.stateRoot, 'review');
      if (!review) return [];
      const { hosts, policy } = review;
      return hosts.flatMap(h => h.cap && h.ncpu && h.load1 !== null && h.load1 / h.ncpu < policy.busyLoadPerCpuMin
        ? [{ host: h.host, used: h.cap, capacity: reviewHostBound(h, policy) ?? 0 }] : []);
    },
    async scale(pool, n, key, from, endsAt) {
      if (pool.kind === 'hand') {
        const { liveHandCostPerHour, liveHandPoolScalePolicy } = await import('../hand-pool-scale/live.js');
        const policy = liveHandPoolScalePolicy(undefined, o.stateRoot);
        if ((policy.maxHands + n) * await liveHandCostPerHour() * 24 > policy.budgetUsdPerDay)
          return { ok: false, reason: 'daily hand budget exceeded' };
        return increase(pool.opsKey!, n, key);
      }
      const { loadFleet, loadSpotPolicy, paceUsd, budgetUsd } = await import('../../res-graphs/spot-workers.js');
      const root = resRoot(o.seatState ?? process.env.ELANOUS_SEAT_STATE ?? seatStateRoot());
      const now = o.now, ttlMin = (Date.parse(endsAt) - now.getTime()) / 60_000;
      return withLeaseLock(root, key, (): AdmitResult => {
        const fleet = loadFleet(root), policy = loadSpotPolicy(), leases = loadLeasesStrict(root);
        const facts: import('../../res-graphs/spot-workers.js').SpotFacts = JSON.parse(readFileSync(join(root, 'spot-workers', 'facts.json'), 'utf8'));
        const age = (now.getTime() - Date.parse(facts.at)) / 60_000;
        const pace = paceUsd(facts, fleet);
        if (!(ttlMin > 0 && age >= 0 && age <= policy.launchWhen.maxFactAgeMin && pace != null && Number.isFinite(pace) && pace <= budgetUsd(policy)))
          return { ok: false, reason: 'spot budget exceeded or facts stale' };
        const ready = fleet.workers.filter(w => w.market === 'spot' && w.state === 'ready' && !w.quarantineRetiring && !w.notice && !w.burstDraining && w.stage !== 'drill');
        const free = ready.filter(w => !liveLease(leases, w.host, now));
        const before = ready.length - free.length;
        if (leases.filter(l => l.reason === key && l.requester === from).length === n)
          return { ok: true, pool: 'spot', before: before - n, after: before, replayed: true };
        if (free.length < n || before + n > policy.fleet.maxWorkers) return { ok: false, reason: 'insufficient ready spot hosts' };
        const added = free.slice(0, n).map((w): Lease => ({
          id: mintLeaseId(leases, 'L', w.host, now), host: w.host, ttlMin, reason: key, requester: from, state: 'active',
          requestedAt: now.toISOString(), startedAt: now.toISOString(), endsAt, ratePerHourUsd: w.hourlyUsd,
          budgetUsd: w.hourlyUsd * ttlMin / 60, local: true, // already running, only spot-workers owns cloud stop
        }));
        saveLeases(root, [...leases, ...added]);
        return { ok: true, pool: 'spot', before, after: before + n, replayed: false };
      });
    },
    lease(req) {
      const rec = requestGuardianHostLease({ requestId: req.requestId, runId: req.runId, requestedBy: req.requestedBy, consumer: `${req.pool.poolPurpose}-pool`,
        purpose: `${req.pool.kind}+${req.n}`, host: req.host, priority: 'normal', expiresAt: req.expiresAt }, o.now, path);
      return { leaseId: rec.leaseId, state: rec.state, expiresAt: rec.request.expiresAt, ...(rec.reason ? { reason: rec.reason } : {}) };
    },
    async admit(req): Promise<AdmitResult> {
      const all = events();
      const granted = all.findIndex(e => e.event === 'guardian-host-lease' && e.record.leaseId === req.leaseId && e.record.state === 'active');
      if (granted < 0) return { ok: false, reason: 'lease-not-found' };
      if (req.pool.kind === 'review-slot') {
        const before = review?.hosts.find(h => h.host === req.host)?.cap;
        if (!review || !before || !liveSetReviewHostCap(req.host, before, before + req.n, review.policy).ok)
          return { ok: false, reason: 'review cap changed or unavailable' };
        return { ok: true, pool: 'review', before, after: before + req.n, replayed: false };
      }
      const room = roomsFrom(all.slice(0, granted), req.pool.kind, req.pool.poolPurpose).find(r => r.host === req.host);
      if (!room || room.used + req.n > room.capacity) return { ok: false, reason: 'host budget changed' };
      const plan = admittedPool(activeResourcePools(all.slice(0, granted)), req.pool.poolPurpose, req.host, req.n);
      if (!plan) return { ok: false, reason: `no ${req.pool.poolPurpose} pool declared` };
      const before = plan.expected.members.find(m => m.host === req.host)?.count ?? 0;
      const changed = replaceResourcePool(plan.next, plan.expected, o.now, path); // throws «stale» when the pool moved since the lease
      if (req.pool.opsKey) {
        try { await increase(req.pool.opsKey, req.n, req.leaseId); }
        catch (e) {
          if (changed) replaceResourcePool(plan.expected, plan.next, o.now, path);
          throw e;
        }
      }
      return { ok: true, pool: poolKey(plan.next), before, after: before + req.n, replayed: !changed };
    },
    release(leaseId, reason) { endGuardianHostLease(leaseId, reason, o.now, path); },
    status() {
      const all = events();
      const gate = p.pools.find(pool => pool.kind === 'gate-slot')!;
      const rooms = roomsFrom(all, gate.kind, gate.poolPurpose);
      const nowMs = o.now.getTime();
      const slots = slotLeaseRecords(all).filter(l => l.state === 'active' && (!l.expiresAt || Date.parse(l.expiresAt) > nowMs)).length;
      const hostLeases = guardianHostLeaseRecords(all).filter(l => l.state === 'active' && Date.parse(l.request.expiresAt) > nowMs).length;
      const pool = rooms.length ? rooms.map(r => `${r.host} ${r.used}/${r.capacity}`).join(' · ') : '없음';
      let extra: readonly string[] = [];
      try { extra = o.extraStatus?.() ?? []; } catch { extra = []; }
      return [`${gate.poolPurpose} 풀(쓰는/상한): ${pool}`, `활성 임대: 슬롯 ${slots} · 호스트 ${hostLeases}`, ...extra];
    },
  };
}

/** Consecutive scale-up refusals keyed by the requested capability (or lane for untagged requests).
 * A repeated response to the same request is not a second refusal. Grants reset only their own purpose. */
export function capacityRefusalStreaks(rows: readonly import('../gate-desk/capacity.js').CapRow[], nowMs: number, p: { count: number; windowMin: number }): Array<{ lane: string; purpose: string; refused: number; whys: string[] }> {
  const requests = new Map(rows.filter((r): r is import('../gate-desk/capacity.js').RequestRow => r.type === 'request').map(r => [r.id, r]));
  const seen = new Set<string>();
  const streaks = new Map<string, { lane: string; purpose: string; refused: number; whys: string[] }>();
  const responses = rows.filter((r): r is import('../gate-desk/capacity.js').ResponseRow => r.type === 'response' && r.requestKind === 'scale-up')
    .slice().sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const r of responses) {
    const t = Date.parse(r.at);
    if (!Number.isFinite(t) || t > nowMs || nowMs - t > p.windowMin * 60_000 || seen.has(r.requestId)) continue;
    seen.add(r.requestId);
    const req = requests.get(r.requestId);
    const purpose = req?.requiredHostTag ? `capability:${req.requiredHostTag}` : `lane:${r.lane}`;
    // Readiness has its own lane threshold and daily card. Keep the raw refusal in the ledger for deskAsk.
    if (r.decision !== 'refused' || r.refusalClass === 'spot-held-readiness') { streaks.delete(purpose); continue; }
    const prior = streaks.get(purpose);
    streaks.set(purpose, { lane: r.lane, purpose, refused: (prior?.refused ?? 0) + 1, whys: [...new Set([...(prior?.whys ?? []), r.why])] });
  }
  return [...streaks.values()].filter(s => s.refused >= p.count);
}

/** CAPACITY-REFUSAL-ESCALATE (12-16 test-run 58 queued · wait 104 min · userns candidates 0): a refusal streak already raises a
 *  GUARDIAN card and rides to the spot fleet as a desk ask (spot-workers deskAsk) — but when the spot fleet then did not launch
 *  (no candidate image for the capability · a guard denied · its decision is stale) nobody above GUARDIAN heard, and when the
 *  land refusals were mostly infra-RED the streak was read as «too few hosts» when the hosts were broken.
 *  Pure: per streak one verdict —
 *    infra-red      the kpi-capacity land tally shows infra-RED ≥ every other RED (and > 0) → one OP card naming the cause, per day
 *    supplied       the spot fleet decided `launch` inside the same refusal window → no card (the supply is on its way)
 *    supply-failed  otherwise → one OP card per purpose per day, quoting the spot decision (or «unreadable / stale»)
 *  No number lives here: the window is the refusal policy's (job-kinds.yaml capacity.refusal_incident.window_min). */
export interface SpotDecisionFact { readonly ts?: unknown; readonly choice?: unknown; readonly why?: unknown; readonly decidedBy?: unknown }
export interface RefusalEscalation {
  readonly purpose: string; readonly verdict: 'infra-red' | 'supplied' | 'supply-failed';
  readonly card: { readonly key: string; readonly detail: string } | null;
}
export function planRefusalEscalation(
  streaks: readonly { lane: string; purpose: string; refused: number; whys: readonly string[] }[],
  o: { nowMs: number; windowMin: number; spot: SpotDecisionFact | null; landTop: readonly { cls?: unknown; n?: unknown }[] | null },
): RefusalEscalation[] {
  if (!streaks.length) return [];
  const day = new Date(o.nowMs + 9 * 3_600_000).toISOString().slice(0, 10); // not-policy: KST day (the incident key's day, as refusalStreaks)
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  const infraRed = (o.landTop ?? []).filter(r => r.cls === 'infra').reduce((a, r) => a + n(r.n), 0);
  const otherRed = (o.landTop ?? []).filter(r => r.cls !== 'infra').reduce((a, r) => a + n(r.n), 0);
  if (infraRed > 0 && infraRed >= otherRed) {
    const purposes = streaks.map(s => `${s.purpose} ×${s.refused}`).join(' · ');
    return streaks.map((s, i) => ({ purpose: s.purpose, verdict: 'infra-red' as const, card: i ? null : { key: `capacity-refusal-infra-red:${day}`,
      detail: `[용량 · 원인 = infra-RED] 증설 거절 연속(${purposes}) — 착지 거절 중 infra-RED ${infraRed} ≥ 그 밖 ${otherRed}: 호스트 수가 아니라 호스트 고장이 원인 · 확인: eln job capacity --json · kpi-capacity facts.json land.top` } }));
  }
  const ts = typeof o.spot?.ts === 'string' ? Date.parse(o.spot.ts) : NaN;
  const fresh = Number.isFinite(ts) && ts <= o.nowMs && o.nowMs - ts <= o.windowMin * 60_000;
  const launched = fresh && o.spot?.choice === 'launch';
  const spotWhy = !o.spot ? 'spot decision unreadable' : !fresh ? `spot decision stale (${typeof o.spot.ts === 'string' ? o.spot.ts : '?'})`
    : `spot ${String(o.spot.choice)} by ${String(o.spot.decidedBy ?? '?')}: ${String(o.spot.why ?? '').slice(0, 160)}`; // not-policy: display truncation
  return streaks.map(s => launched ? { purpose: s.purpose, verdict: 'supplied' as const, card: null }
    : { purpose: s.purpose, verdict: 'supply-failed' as const, card: { key: `capacity-refusal-supply-failed:${s.purpose}:${day}`,
      detail: `[용량 · 후보 공급 실패] ${s.purpose}(${s.lane}) 증설 ${s.refused}회 연속 거절 — 스팟 공급이 따르지 않음: ${spotWhy} · 거절 사유: ${s.whys.join(' | ').slice(0, 240)} · 확인: eln job capacity --json · guardian-spot-workers decision.json` } }); // not-policy: display truncation
}
