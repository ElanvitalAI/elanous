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

export function liveCapacityDoorPorts(p: CapacityDoorPolicy, o: { ledger?: string; now: Date; extraStatus?: () => readonly string[] }): CapacityDoorPorts {
  const path = o.ledger ?? resourceLedgerPath();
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
    rooms: () => roomsFrom(events(), p.request.kind, p.request.poolPurpose),
    lease(req) {
      const rec = requestGuardianHostLease({ requestId: req.requestId, runId: req.runId, requestedBy: req.requestedBy, consumer: `${p.request.poolPurpose}-pool`,
        purpose: `${p.request.kind}+${req.n}`, host: req.host, priority: 'normal', expiresAt: req.expiresAt }, o.now, path);
      return { leaseId: rec.leaseId, state: rec.state, expiresAt: rec.request.expiresAt, ...(rec.reason ? { reason: rec.reason } : {}) };
    },
    admit(req): AdmitResult {
      const all = events();
      const granted = all.findIndex(e => e.event === 'guardian-host-lease' && e.record.leaseId === req.leaseId && e.record.state === 'active');
      if (granted < 0) return { ok: false, reason: 'lease-not-found' };
      const plan = admittedPool(activeResourcePools(all.slice(0, granted)), p.request.poolPurpose, req.host, req.n);
      if (!plan) return { ok: false, reason: `no ${p.request.poolPurpose} pool declared` };
      const before = plan.expected.members.find(m => m.host === req.host)?.count ?? 0;
      const changed = replaceResourcePool(plan.next, plan.expected, o.now, path); // throws «stale» when the pool moved since the lease
      return { ok: true, pool: poolKey(plan.next), before, after: before + req.n, replayed: !changed };
    },
    release(leaseId, reason) { endGuardianHostLease(leaseId, reason, o.now, path); },
    status() {
      const all = events();
      const rooms = roomsFrom(all, p.request.kind, p.request.poolPurpose);
      const nowMs = o.now.getTime();
      const slots = slotLeaseRecords(all).filter(l => l.state === 'active' && (!l.expiresAt || Date.parse(l.expiresAt) > nowMs)).length;
      const hostLeases = guardianHostLeaseRecords(all).filter(l => l.state === 'active' && Date.parse(l.request.expiresAt) > nowMs).length;
      const pool = rooms.length ? rooms.map(r => `${r.host} ${r.used}/${r.capacity}`).join(' · ') : '없음';
      let extra: readonly string[] = [];
      try { extra = o.extraStatus?.() ?? []; } catch { extra = []; }
      return [`${p.request.poolPurpose} 풀(쓰는/상한): ${pool}`, `활성 임대: 슬롯 ${slots} · 호스트 ${hostLeases}`, ...extra];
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
    if (r.decision !== 'refused') { streaks.delete(purpose); continue; }
    const prior = streaks.get(purpose);
    streaks.set(purpose, { lane: r.lane, purpose, refused: (prior?.refused ?? 0) + 1, whys: [...new Set([...(prior?.whys ?? []), r.why])] });
  }
  return [...streaks.values()].filter(s => s.refused >= p.count);
}
