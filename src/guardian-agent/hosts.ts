// 수호자 (guardian) — host probe ⊕ PREGATE-HOST-BALANCE (LLM 0).
//
// S: 11-27 07:3x — msb1 (32 cpu) load 135 while minim5 1.9/18, minih 3.8/14, mbp 4.7/18 sat idle; the pregate launcher
//    allowed msb1/minim5/gcp2 only and `eln self gate --remote` always took gateRemote.host (msb1).
// C: placement never looked at load per core, and minih/mbp were not candidates.
// A: `probeHost` reads 1-min load and ncpu (local or one ssh, 10 s bound); `pickHost` takes the reachable, unreserved
//    candidate with the lowest load/ncpu, local hosts before paid VMs (a paid VM is chosen only when no local host has
//    headroom and the caller allows it — the guardian escalates paid starts to OP instead).
import { cpuRow, loadCapacityPolicy, readTicks, validDiskFreeMb, type CapacityPolicy, type CpuTicks } from '../kit/resource-facts/capacity';
import { tuiCpuFacts } from '../kit/resource-facts/tui-cpu.js';
import type { HostProbe } from '../kit/resource-facts/host-probe.js';
import { loadActorContractPolicy } from '../worker/actor-register.js';
import { debug } from '../debug/log.js';
import { activeResourceLeases, recordWorldEventsWith, resourceLedgerPath, slotLeaseRecords, type ResourceLedgerEvent } from '../resource-ledger/resource-ledger.js';
import type { WorldActorEvent } from '../resource-ledger/world-ledger-events.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { availabilityStep, liveAvailabilityPolicy, POLICY_ABSENT, type AvailabilityPolicy } from '../kit/resource-facts/availability.js';
import type { WorldActor } from '../resource-ledger/world-types.js';
import { DISK_NOTE, NOT_READY } from '../kit/resource-facts/host-tags.js';
import { diskPressure } from '../kit/resource-facts/disk-pressure.js';
import { diskHoldOf, type DiskHold } from '../kit/reap/hand-wt-age.js';
import { notReadyNote } from '../kit/host-readiness/index.js';
import { loadRoomPolicy, stopGb, type RoomPolicy } from '../guardian/host-room-table.js';

/** Paid VMs only as a last resort and never auto-started here — «paid» is the world ledger row's `paid` flag (resource facts),
 *  never a host list in code (HOST-CLASS-FROM-LEDGER · 대표 12-21 07:3x: a fixed `PAID_HOSTS` list kept aws4·aws5 out of the budget).
 *  CLOUD-HQ-FORMAL (대표 12-03): the probe set and «which host is the HQ» come from resource facts (kit/resource-facts
 *  pulseProbeHosts · facts.hq), not from an office host list — office hosts are capacity hosts like any other. */
let paidCache: { at: number; paid: ReadonlySet<string> } | null = null;
/** The ledger's paid hosts (resource facts · read at most once a minute · unreadable = none known). */
function livePaidHosts(nowMs = Date.now()): ReadonlySet<string> {
  if (paidCache && nowMs - paidCache.at < 60_000) return paidCache.paid;
  let paid = new Set<string>();
  try {
    const rf = require('../kit/resource-facts/facts.js') as typeof import('../kit/resource-facts/facts.js');
    paid = new Set(rf.resourceFacts().hosts.filter(h => h.paid === true).map(h => h.host.toLowerCase()));
  } catch { /* facts unreadable: no host is known as paid */ }
  paidCache = { at: nowMs, paid };
  return paid;
}
// Headroom (load per core) = the guardian policy host_load_per_cpu_max (graphs/loop-agents/guardian/agent.yaml · def.ts gp()).

export { probeHost, type HostProbe, type ProbeDeps } from '../kit/resource-facts/host-probe.js';
export const ratio = (p: HostProbe): number => (p.load1 !== null && p.ncpu ? p.load1 / p.ncpu : Number.POSITIVE_INFINITY);
/** Is `host` a paid VM — by the ledger facts given, else the live resource facts. */
export const isPaid = (host: string, facts?: readonly { readonly host: string; readonly paid?: boolean }[]): boolean => {
  const key = host.slice(host.lastIndexOf('@') + 1).toLowerCase();
  return facts ? facts.some(f => f.host.toLowerCase() === key && f.paid === true) : livePaidHosts().has(key);
};

/** The least-loaded usable host — local before paid, then lowest load/ncpu, then candidate order. */
export function pickHost(probes: readonly HostProbe[], opts: { allowPaid?: boolean } = {}): { host: string | null; why: string; ranked: Array<{ host: string; ratio: number }> } {
  const usable = probes.filter(p => p.reachable && !diskPressure(p) && !p.reserved && !p.hq && p.load1 !== null && p.ncpu && (opts.allowPaid || !(p.paid ?? isPaid(p.host))));
  const ranked = usable.map((p, i) => ({ p, i, r: ratio(p), paid: p.paid ?? isPaid(p.host) }))
    .sort((a, b) => Number(a.paid) - Number(b.paid) || a.r - b.r || a.i - b.i);
  const best = ranked[0];
  const skipped = probes.filter(p => !usable.includes(p)).map(p => `${p.host}:${!p.reachable ? 'unreachable' : diskPressure(p) ? 'disk-pressure' : p.reserved ? 'reserved' : p.hq ? 'hq' : (p.paid ?? isPaid(p.host)) ? 'paid' : 'unmeasured'}`);
  return {
    host: best?.p.host ?? null,
    why: best ? `${best.p.host} load ${best.p.load1!.toFixed(1)}/${best.p.ncpu} = ${best.r.toFixed(2)}${skipped.length ? ` · skipped ${skipped.join(' ')}` : ''}` : `no usable host (${skipped.join(' ') || 'none probed'})`,
    ranked: ranked.map(x => ({ host: x.p.host, ratio: Math.round(x.r * 100) / 100 })),
  };
}

const short = (h: string) => h.split('.')[0]!.toLowerCase();
// ── 임대관 host facts → WORLD-REGISTRY (CEO 10:5x «machines must be routed by the ledger») ──────────────────────
// kit/resource-facts (#40405) routes from the host rows; the 임대관 keeps them live each pulse: `health` (healthy · unhealthy ·
// reserved during a maintenance window) · `healthNote` · `ncpu` · `load1` · active `leases` · `factsAt`. Roles stay owner /
// policy-declared (resource-facts policy file) — the pulse never writes them, so a policy edit is never shadowed by a ledger row.

/** The facts the 임대관 writes into a host's world row (`meta`), in the resource-facts schema. */
export interface HostFacts { readonly health: 'healthy' | 'unhealthy' | 'reserved'; readonly healthNote?: string; readonly load1: number | null; readonly ncpu: number | null; readonly leases: number; readonly factsAt: string;
  /** HOST-CAPACITY-ORDER: free RAM (GB) at the probe · absent = unread */
  readonly memAvailGb?: number | null;
  /** CLOUD-HQ-FORMAL: when the host stopped answering (null = answering) — graphs/policies/host-availability.yaml threshold. */
  readonly unreachableSince?: string | null;
  readonly diskFreeMb?: number | null;
  /** BUSY-CORES-NOT-LOAD: the cores in use since `cpuTicks` was last written (kit resource-facts/capacity coresUsed). */
  readonly cpuUsed?: number | null; readonly cpuTicks?: CpuTicks | null;
}

/** Use the same heartbeat interval and stall limit as registered actors. */
export const FACTS_REFRESH_MS = loadActorContractPolicy().refreshMs;

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const prevFacts = (m: Record<string, unknown> | undefined): HostFacts | null => {
  if (!m || (m.health !== 'healthy' && m.health !== 'unhealthy' && m.health !== 'reserved') || typeof m.factsAt !== 'string') return null;
  return { health: m.health, ...(typeof m.healthNote === 'string' ? { healthNote: m.healthNote } : {}), load1: num(m.load1), ncpu: num(m.ncpu), leases: num(m.leases) ?? 0, factsAt: m.factsAt,
    diskFreeMb: num(m.diskFreeMb), cpuUsed: num(m.cpuUsed), cpuTicks: readTicks(m.cpuTicks),
    ...(num(m.memAvailGb) !== null ? { memAvailGb: num(m.memAvailGb) } : {}),
    ...(typeof m.unreachableSince === 'string' ? { unreachableSince: m.unreachableSince } : {}) };
};
/** A host whose row says it is in a maintenance window (draining · maintenance) — set by the 임대관's maintenance planner. */
const inWindow = (m: Record<string, unknown> | undefined): boolean => {
  const w = m?.maintenance;
  return !!w && typeof w === 'object' && ((w as { phase?: unknown }).phase === 'draining' || (w as { phase?: unknown }).phase === 'maintenance');
};

/** Pure: one probe (+ the row's maintenance state and previous facts) → the facts written to its world row. An unanswered
 *  probe keeps the previous health until the host-availability threshold (CLOUD-HQ-FORMAL · kit availabilityStep); with no
 *  previous row or no policy (threshold 0) it is unhealthy at once, as before. */
export function hostFacts(p: HostProbe, leases: number, at: string, maintenance = false, prev: HostFacts | null = null, policy?: AvailabilityPolicy): HostFacts {
  const measured = p.reachable && p.load1 !== null && !!p.ncpu;
  const step = availabilityStep(prev, measured, p.why ?? (p.reachable ? 'unmeasured probe' : 'unreachable'), new Date(at), policy ?? POLICY_ABSENT);
  const health = maintenance ? 'reserved' as const : step.health;
  const note = maintenance ? 'maintenance window' : step.note ?? undefined;
  const diskFreeMb = p.reachable && validDiskFreeMb(p.diskFreeMb) ? p.diskFreeMb : prev?.diskFreeMb;
  return {
    health,
    ...(note ? { healthNote: note.slice(0, 160) } : {}),
    load1: measured ? p.load1 : prev?.load1 ?? null,
    ncpu: measured ? p.ncpu : prev?.ncpu ?? null,
    leases,
    factsAt: at,
    ...(diskFreeMb !== undefined ? { diskFreeMb } : {}),
    ...(typeof p.memAvailGb === 'number' ? { memAvailGb: p.memAvailGb } : {}),
    ...(step.unreachableSince ? { unreachableSince: step.unreachableSince } : {}),
  };
}

/** Pure: rewrite only on a material change (health · leases · load/ncpu moved ≥ 0.25) or when the last write is ≥ FACTS_REFRESH_MS old. */
export function factsChanged(prev: HostFacts | null, next: HostFacts): boolean {
  if (!prev) return true;
  const moved = (a: number | null | undefined, b: number | null | undefined) => {
    const pr = a != null && prev.ncpu ? a / prev.ncpu : null; const nr = b != null && next.ncpu ? b / next.ncpu : null;
    return (pr === null) !== (nr === null) || (pr !== null && nr !== null && Math.abs(pr - nr) >= 0.25);
  };
  // An unreadable or future stamp cannot prove freshness (same contract as factsOnly).
  const age = Date.parse(next.factsAt) - Date.parse(prev.factsAt);
  return (prev.diskFreeMb ?? null) !== (next.diskFreeMb ?? null) || prev.health !== next.health || prev.leases !== next.leases || (prev.unreachableSince ?? null) !== (next.unreachableSince ?? null)
    || moved(prev.load1, next.load1) || moved(prev.cpuUsed, next.cpuUsed)
    || Math.abs((prev.memAvailGb ?? 0) - (next.memAvailGb ?? 0)) >= 4
    || !Number.isFinite(age) || age < 0 || age >= FACTS_REFRESH_MS;
}

/** RES-LEDGER-WRITE-ON-CHANGE: capacity (and its heartbeat) is rewritten only when the measured capacity moved or the
 *  last heartbeat is older than the keepalive. An observed probe whose row already says the same thing writes nothing. */
function capacityChanged(prev: Record<string, unknown> | undefined, capacity: Record<string, unknown> | null, at: string, by: string): boolean {
  if (!capacity) return false;
  const prior = prev?.capacity;
  const beat = typeof prev?.lastHeartbeatAt === 'string' ? Date.parse(prev.lastHeartbeatAt) : Number.NaN;
  const moved = !prior || typeof prior !== 'object' || JSON.stringify(prior) !== JSON.stringify(capacity) || prev?.lastHeartbeatSource !== by;
  return moved || !Number.isFinite(beat) || Date.parse(at) - beat >= FACTS_REFRESH_MS;
}

/** Pure: active slot + resource leases per host from the lease ledger. */
export function leasesByHost(events: readonly ResourceLedgerEvent[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of slotLeaseRecords(events)) if (l.state === 'active') out[short(l.host)] = (out[short(l.host)] ?? 0) + 1;
  for (const l of activeResourceLeases(events)) out[short(l.host)] = (out[short(l.host)] ?? 0) + 1;
  return out;
}

/** Pure: the disk hold of one host after this probe. The hold used to need the receipt of a finished clean-up, and nothing has started that
 *  clean-up since #48802: a Mac with 22 GB left was never held (12-24). The free space alone decides now, on the lines of host-room.yaml. */
function holdAfter(p: HostProbe, meta: WorldActor['meta'] | undefined, room: RoomPolicy | null, at: string): DiskHold | null {
  const was = diskHoldOf(meta);
  if (!room || !p.room || p.hq || meta?.hq === true || !p.reachable || !validDiskFreeMb(p.diskFreeMb)) return was;
  const host = p.room, freeGb = p.diskFreeMb / 1024;
  if (was) return freeGb >= stopGb(host, room, true) ? null : was;
  return freeGb >= stopGb(host, room) ? null : { since: at, freeMb: p.diskFreeMb, why: `${Math.floor(freeGb)} GB free, ${stopGb(host, room)} GB needed` };
}
let roomWarned = false;
/** An unreadable table changes no hold. */
function roomPolicy(): RoomPolicy | null {
  try { return loadRoomPolicy(); } catch (e) {
    if (!roomWarned) { roomWarned = true; debug.log('guardian.lease', 'host-room-unreadable', { error: String(e).slice(0, 200) }, { level: 'warn' }); }
    return null;
  }
}

/** Pure: the world-actor events the 임대관 appends for this pulse's probes (changed rows only). */
export function hostFactsEvents(probes: readonly HostProbe[], actors: readonly Pick<WorldActor, 'id' | 'meta'>[], leases: Readonly<Record<string, number>>, now: Date, by = 'loop:guardian/lease', policy: AvailabilityPolicy = liveAvailabilityPolicy(), recovered = false, capacityPolicy?: CapacityPolicy): WorldActorEvent[] {
  const at = now.toISOString();
  // A batch can contain multiple probes for a host. Compare with the pending write too.
  const current = new Map(actors.map(a => [a.id, a.meta]));
  const rows: WorldActorEvent[] = [];
  const room = roomPolicy();
  const cpuPolicy = probes.some(p => p.cpuTicks) ? capacityPolicy ?? loadCapacityPolicy() : null;
  for (const p of probes) {
    // Match the registry owner (host wins over vm), including cloud rows outside legacy defaults.
    const kind = current.has(`host:${p.host}`) ? 'host'
      : current.has(`vm:${p.host}`) || (p.paid ?? isPaid(p.host)) ? 'vm' : 'host';
    const id = `${kind}:${p.host}`;
    const meta = current.get(id);
    const prev = prevFacts(meta);
    const tui = policy.tuiCpu && p.tuiCpu !== undefined && (p.tuiCpu.length || Array.isArray(meta?.tuiCpu))
      ? tuiCpuFacts(p.host, p.tuiCpu ?? [], recovered ? undefined : meta, now.getTime(), policy.tuiCpu) : undefined;
    const tuiChanged = tui && (JSON.stringify(tui.tuiCpu) !== JSON.stringify(meta?.tuiCpu)
      || JSON.stringify(tui.tuiCpuBreaches) !== JSON.stringify(meta?.tuiCpuBreaches));
    // HAND-WORKTREE-AGE-HYGIENE: a host whose disk stayed under hand_wt_age.hold after the hand tree pass is reserved (out of
    // hand placement and pregate) until the same pass releases it — the maintenance window's note wins when both hold.
    const disk = holdAfter(p, meta, room, at), held = JSON.stringify(disk) !== JSON.stringify(diskHoldOf(meta)) ? { diskHold: disk } : {};
    const base = hostFacts(p, leases[p.host] ?? 0, at, inWindow(meta) || disk !== null, recovered && prev ? { ...prev, unreachableSince: null } : prev, policy);
    const unready = base.health === 'healthy' ? notReadyNote(meta) : null;
    const maintenance = meta?.maintenance as { note?: unknown } | undefined;
    const reason = inWindow(meta) && typeof maintenance?.note === 'string' && maintenance.note.trim() ? maintenance.note : null;
    const next: HostFacts = disk && !inWindow(meta) ? { ...base, healthNote: `${DISK_NOTE} — ${disk.why}`.slice(0, 160) }
      : unready ? { ...base, health: 'reserved', healthNote: unready }
        : reason ? { ...base, healthNote: reason.slice(0, 160) } : base;
    // A probe without an answer clears the old reading: the row's stamp moves on, and a use from before would look fresh.
    const cpu = cpuRow(prev ?? { cpuUsed: num(meta?.cpuUsed), cpuTicks: readTicks(meta?.cpuTicks) }, p.reachable ? p.cpuTicks : null, p.ncpu, cpuPolicy);
    const observed = p.reachable && typeof p.ncpu === 'number' && Number.isFinite(p.ncpu) && p.ncpu > 0
      && typeof p.load1 === 'number' && Number.isFinite(p.load1) && p.load1 >= 0
      && typeof p.memAvailGb === 'number' && Number.isFinite(p.memAvailGb) && p.memAvailGb >= 0 && validDiskFreeMb(p.diskFreeMb);
    const capacity = observed ? {
      ...(meta?.capacity && typeof meta.capacity === 'object' ? meta.capacity : {}),
      cores: p.ncpu, load1: p.load1,
      ...(typeof p.memAvailGb === 'number' ? { memAvailGb: p.memAvailGb } : {}),
      ...(p.memTotalGb ? { memTotalGb: p.memTotalGb } : {}),
      ...(validDiskFreeMb(p.diskFreeMb) ? { diskFreeGb: p.diskFreeMb / 1024 } : {}),
    } : null;
    const writeCapacity = capacityChanged(meta, capacity, at, by);
    // An observed probe used to append a world-actor row every pulse (hosts.ts observed ⇒ always write). Same facts and a
    // fresh heartbeat write nothing; a material change or a keepalive past FACTS_REFRESH_MS still writes one row.
    const heartbeat = writeCapacity && capacity ? { capacity, lastHeartbeatAt: at, lastHeartbeatSource: by } : {};
    let patch: Record<string, unknown>;
    if (p.factsOnly) {
      if (!p.reachable || p.load1 === null || !p.ncpu) continue;
      // Reserved workers need not have a health field. Compare only what this writer owns.
      const { load1, ncpu, leases, factsAt, memAvailGb, diskFreeMb } = next;
      const measured = { load1, ncpu, leases, memAvailGb, diskFreeMb };
      const age = now.getTime() - Date.parse(String(meta?.factsAt));
      // This writer owns no health word, except the one its own hold put there. Another's hold keeps its word, and a verdict that still
      // says «not-ready» takes over when the disk is well again.
      const note = String(meta?.healthNote ?? ''), ours = note.startsWith(DISK_NOTE), unready = notReadyNote(meta);
      const word = !('diskHold' in held) || inWindow(meta) ? {}
        : disk ? meta?.health === 'reserved' && !ours && !note.startsWith(NOT_READY) ? {} : { health: 'reserved', healthNote: next.healthNote }
          : meta?.health === 'reserved' && ours ? unready ? { healthNote: unready } : { health: 'healthy', healthNote: null } : {};
      if (!tuiChanged && !writeCapacity && !('diskHold' in held) && (cpu?.cpuUsed ?? null) === num(meta?.cpuUsed) && age >= 0 && age < FACTS_REFRESH_MS
        && Object.entries(measured).every(([key, value]) => value === undefined || meta?.[key] === value)) continue;
      patch = { ...measured, factsAt, ...cpu, ...tui, ...heartbeat, ...held, ...word };
    } else {
      if (!tuiChanged && !factsChanged(prev, { ...next, ...cpu }) && !writeCapacity && !('diskHold' in held)) continue;
      patch = { ...next, ...held, ...cpu, ...tui, ...heartbeat, ...(meta && 'diskFreeMb' in meta ? { diskFreeMb: next.diskFreeMb ?? null } : {}),
        healthNote: next.healthNote ?? null, unreachableSince: next.unreachableSince ?? null };
    }
    current.set(id, { ...meta, ...patch });
    rows.push({ event: 'world-actor', at, by, actor: { id, kind, mode: 'owner', host: p.host,
      ...(p.factsOnly ? {} : { registered: true }), meta: patch } });
  }
     return rows;
}

/** Write the probes' facts. Recovery requires a confirmed ledger operation and propagates failures. */
export function writeHostFacts(probes: readonly HostProbe[], now = new Date(), path = resourceLedgerPath(), recovered = false): number {
  try {
    let locked = false;
    const rows = recordWorldEventsWith(path, events => {
      locked = true;
      const { actors } = foldWorld(events, now);
      const rows = hostFactsEvents(probes, actors, leasesByHost(events), now, undefined, undefined, recovered);
      if (!recovered) return rows;

      // The HQ hold spans the pool. Reset skipped hosts' clocks without refreshing their probe facts.
      const probed = new Set(probes.map(probe => probe.host));
      for (const { id, kind, host, meta } of actors) {
        if ((kind !== 'host' && kind !== 'vm') || !host || probed.has(host) || typeof meta.unreachableSince !== 'string') continue;
        rows.push({ event: 'world-actor', at: now.toISOString(), by: 'loop:guardian/lease',
          actor: { id, kind, mode: 'owner', meta: { unreachableSince: null } } });
      }
      return rows;
    });
    if (!locked) throw new Error('host facts ledger write refused');
    for (const row of rows) {
      const breaches = row.event === 'world-actor' && row.actor.meta?.tuiCpuBreaches;
      if (Array.isArray(breaches)) for (const breach of breaches) {
        try { debug.log('guardian.lease', 'idle-hand-cpu-breach', breach, { level: 'warn' }); } catch { /* already recorded */ }
      }
    }
    if (rows.length) { try { debug.log('guardian.lease', 'host-facts-written', { rows: rows.length, unhealthy: rows.filter((r): r is WorldActorEvent => r.event === 'world-actor' && r.actor.meta?.health === 'unhealthy').map(r => r.actor.host).join(',') }); } catch { /* observe only */ } }
    return rows.filter(r => r.event === 'world-actor' && r.actor.meta?.factsAt !== undefined).length;
  } catch (e) {
    try { debug.log('guardian.lease', 'host-facts-write-failed', { error: (e as Error).message.slice(0, 200) }, { level: 'warn' }); } catch { /* observe only */ }
    if (recovered) throw e;
    return 0;
  }
}
