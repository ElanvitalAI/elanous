// 수호자 (guardian) — host probe ⊕ PREGATE-HOST-BALANCE (LLM 0).
//
// S: 11-27 07:3x — msb1 (32 cpu) load 135 while minim5 1.9/18, minih 3.8/14, mbp 4.7/18 sat idle; the pregate launcher
//    allowed msb1/minim5/gcp2 only and `eln self gate --remote` always took gateRemote.host (msb1).
// C: placement never looked at load per core, and minih/mbp were not candidates.
// A: `probeHost` reads 1-min load and ncpu (local or one ssh, 10 s bound); `pickHost` takes the reachable, unreserved
//    candidate with the lowest load/ncpu, local hosts before paid VMs (a paid VM is chosen only when no local host has
//    headroom and the caller allows it — the guardian escalates paid starts to OP instead).
import { CPU_TICKS, localCpuTicks, cpuRow, cpuTicks, DISK_FREE_KB, loadCapacityPolicy, MEM_AVAIL_KB, memGb, parseDiskFreeKb, localDiskFreeMb, readTicks, validDiskFreeMb, type CapacityPolicy, type CpuTicks } from '../kit/resource-facts/capacity';
import { spawnSync } from 'node:child_process';
import { loadActorContractPolicy } from '../worker/actor-register.js';
import { cpus, freemem, hostname, loadavg } from 'node:os';
import { debug } from '../debug/log.js';
import { activeResourceLeases, recordWorldEventsWith, resourceLedgerPath, slotLeaseRecords, type ResourceLedgerEvent } from '../resource-ledger/resource-ledger.js';
import type { WorldActorEvent } from '../resource-ledger/world-ledger-events.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { availabilityStep, liveAvailabilityPolicy, POLICY_ABSENT, type AvailabilityPolicy } from '../kit/resource-facts/availability.js';
import type { WorldActor } from '../resource-ledger/world-types.js';
import { diskHoldOf } from '../kit/reap/hand-wt-age.js';
import { ps51Argv, decodeProbeOutput as decodeOutput } from '../kit/win-ps/ps51.js';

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

export interface HostProbe { readonly factsOnly?: boolean; readonly host: string; readonly reachable: boolean; readonly load1: number | null; readonly ncpu: number | null; readonly reserved?: boolean; readonly paid?: boolean; readonly why?: string;
  /** HOST-CAPACITY-ORDER: free RAM (GB · Linux MemAvailable · macOS free+inactive+speculative pages) · absent = unread */
  readonly memAvailGb?: number | null;
  /** Available MiB of the fuller disk under the home and fleet-work folders; null means measurement failed. */
  readonly diskFreeMb?: number | null;
  /** BUSY-CORES-NOT-LOAD: the CPU's running totals (Linux) · absent = no such reading on this host. */
  readonly cpuTicks?: CpuTicks | null;
  /** The HQ host (resource facts `hq` · lease holder ⊕ federation.yaml) — never runs heavy work (HQ_HEAVY_FORBIDDEN). */
  readonly hq?: boolean;
  /** HOST-PROBE-RC-NOT-TRANSPORT: the ssh exit code of a failed probe (255 = transport · 1 = the remote shell answered but the POSIX
   *  probe did not run · 0 = answered, unparsable) · absent or null = no exit status */
  readonly rc?: number | null;
  /** Remote output proves the command answered, even when no measurement or exit code survived. */
  readonly commandFailure?: 'probe-command-failed' | 'unknown';
  readonly rawOutput?: Buffer;
}
export const ratio = (p: HostProbe): number => (p.load1 !== null && p.ncpu ? p.load1 / p.ncpu : Number.POSITIVE_INFINITY);
/** Is `host` a paid VM — by the ledger facts given, else the live resource facts. */
export const isPaid = (host: string, facts?: readonly { readonly host: string; readonly paid?: boolean }[]): boolean => {
  const key = host.slice(host.lastIndexOf('@') + 1).toLowerCase();
  return facts ? facts.some(f => f.host.toLowerCase() === key && f.paid === true) : livePaidHosts().has(key);
};

/** Pure: the least-loaded usable host — local before paid, then lowest load/ncpu, then candidate order. */
export function pickHost(probes: readonly HostProbe[], opts: { allowPaid?: boolean } = {}): { host: string | null; why: string; ranked: Array<{ host: string; ratio: number }> } {
  const usable = probes.filter(p => p.reachable && !p.reserved && !p.hq && p.load1 !== null && p.ncpu && (opts.allowPaid || !(p.paid ?? isPaid(p.host))));
  const ranked = usable.map((p, i) => ({ p, i, r: ratio(p), paid: p.paid ?? isPaid(p.host) }))
    .sort((a, b) => Number(a.paid) - Number(b.paid) || a.r - b.r || a.i - b.i);
  const best = ranked[0];
  const skipped = probes.filter(p => !usable.includes(p)).map(p => `${p.host}:${!p.reachable ? 'unreachable' : p.reserved ? 'reserved' : p.hq ? 'hq' : (p.paid ?? isPaid(p.host)) ? 'paid' : 'unmeasured'}`);
  return {
    host: best?.p.host ?? null,
    why: best ? `${best.p.host} load ${best.p.load1!.toFixed(1)}/${best.p.ncpu} = ${best.r.toFixed(2)}${skipped.length ? ` · skipped ${skipped.join(' ')}` : ''}` : `no usable host (${skipped.join(' ') || 'none probed'})`,
    ranked: ranked.map(x => ({ host: x.p.host, ratio: Math.round(x.r * 100) / 100 })),
  };
}

const short = (h: string) => h.split('.')[0]!.toLowerCase();
export type ProbeDeps = { timeoutMs?: number; ssh?: typeof spawnSync; tailnetPresence?: (host: string) => string; localTicks?: () => CpuTicks | null };


/** Live probe: this machine directly (OS hostname or its HQ identity), a tailnet-offline host without ssh (CLOUD-HQ-FORMAL ·
 *  replaces the ssh ProxyCommand hack), others over one ssh (BatchMode · 10 s). Never throws. */
export function probeHost(host: string, deps: ProbeDeps & { windows?: boolean } = {}): HostProbe {
  const deadline = deps.timeoutMs === undefined ? null : Date.now() + deps.timeoutMs;
  let me = short(hostname());
  try { me = (require('../hq/hq.js') as typeof import('../hq/hq.js')).hqLocalHostName() || me; } catch { /* OS hostname */ }
  if (short(hostname()) === host || me === host) return { host, reachable: true, load1: loadavg()[0]!, ncpu: cpus().length, memAvailGb: Math.round(freemem() / 2 ** 30), diskFreeMb: localDiskFreeMb(), cpuTicks: (deps.localTicks ?? localCpuTicks)() };
  try {
    const { liveTailnetPresence, cachedTailnetPresence } = require('../kit/resource-facts/availability.js') as typeof import('../kit/resource-facts/availability.js');
    if ((deps.tailnetPresence ?? (deadline === null ? liveTailnetPresence : cachedTailnetPresence))(host) === 'offline') return { host, reachable: false, load1: null, ncpu: null, why: 'tailnet offline' };
  } catch { /* no tailnet view → the ssh probe decides */ }
  const run = (argv: string[]) => {
    const result = (deps.ssh ?? spawnSync)('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, ...argv], { timeout: deadline === null ? 10_000 : Math.max(1, deadline - Date.now()) });
    const status = result.status ?? null;
    const stdout = String(result.stdout ?? '');
    const raw = Buffer.from(result.stderr?.length ? result.stderr : result.stdout ?? '');
    const err = decodeOutput(raw);
    const transport = (status === null || status === 255)
      && (!raw.length || (result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' || SSH_TRANSPORT_ERR.test(err ?? raw.toString()));
    return { status, stdout, raw, err, transport, why: err || result.error?.message || `rc ${status}` };
  };
  const parsed = (out: string) => {
    const lines = out.replace(/\r/gu, '').trim().split('\n');
    const ncpu = Number(lines[0]); const load = Number((lines[1] ?? '').replace(/[{}]/gu, '').trim().split(/\s+/u)[0]);
    return Number.isFinite(ncpu) && ncpu > 0 && Number.isFinite(load) ? { host, reachable: true, load1: load, ncpu, memAvailGb: memGb(lines[2]), diskFreeMb: parseDiskFreeKb(lines[3]), ...(lines[4] ? { cpuTicks: cpuTicks(lines[4], new Date().toISOString()) } : {}) } : null;
  };
  const failed = { host, reachable: false, load1: null, ncpu: null };
  const attempt = (argv: string[]) => {
    const r = run(argv);
    const measured = r.status === 0 ? parsed(r.stdout) : null;
    if (measured) return { ...r, probe: measured };
    if (!r.transport && r.err === null) return { ...r, probe: { ...failed, rc: r.status, commandFailure: 'unknown' as const, why: 'undecodable probe output', rawOutput: r.raw } };
    if (!r.transport && r.status === null) return { ...r, probe: { ...failed, rc: null, commandFailure: 'probe-command-failed' as const, why: r.why.slice(0, 120) } };
    return { ...r, probe: null };
  };
  const posix = [`sysctl -n hw.ncpu 2>/dev/null || nproc; cat /proc/loadavg 2>/dev/null || sysctl -n vm.loadavg; printf '%s\\n' "$(${MEM_AVAIL_KB})"; ${DISK_FREE_KB}; ${CPU_TICKS}`];
  const first = attempt(deps.windows ? ps51Argv(WIN_PROBE_PS) : posix);
  if (first.probe) return first.probe;
  if (first.transport) return { ...failed, rc: first.status, why: first.why.slice(0, 80) };

  // Untagged hosts may still be Windows. A real first exit proves reachability even if the retry times out.
  const last = deps.windows ? first : attempt(ps51Argv(WIN_PROBE_PS));
  if (last.probe) return last.probe;
  const rc = last.transport ? (first.status !== 255 ? first.status : last.status) : last.status === 255 ? 1 : last.status;
  const why = deps.windows ? last.why : `${first.why.slice(0, 80)} · ps51: ${last.why}`;
  return { ...failed, rc, why: rc === 0 ? 'unparsable probe' : why.slice(0, 160) };
}
/** ssh's own failure lines (never a remote program's) */
const SSH_TRANSPORT_ERR = /^(ssh: |ssh_exchange_identification:|kex_exchange|client_loop:|mux_client_|Received disconnect|Disconnected from|Connection (timed out|refused|closed|reset)|Connection to \S+ closed|packet_write_wait:|Read from remote host|Permission denied|Host key verification|banner exchange|Could not resolve)/mu;
/** PowerShell 5.1 twin of the POSIX probe: ncpu · load (CPU % × ncpu — Windows has no load average) · free RAM KiB · home-drive free KiB. */
const WIN_PROBE_PS = `$c=[Environment]::ProcessorCount;$l=(Get-CimInstance Win32_Processor|Measure-Object LoadPercentage -Average).Average;` +
  `$o=Get-CimInstance Win32_OperatingSystem;$d=(Get-PSDrive ($env:USERPROFILE.Substring(0,1))).Free;` +
  `"$c";[string]::Format([System.Globalization.CultureInfo]::InvariantCulture,'{0:F2}',[double]($l/100*$c));"$($o.FreePhysicalMemory)";"$([math]::Floor($d/1024))"`;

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

/** Pure: the world-actor events the 임대관 appends for this pulse's probes (changed rows only). */
export function hostFactsEvents(probes: readonly HostProbe[], actors: readonly Pick<WorldActor, 'id' | 'meta'>[], leases: Readonly<Record<string, number>>, now: Date, by = 'loop:guardian/lease', policy: AvailabilityPolicy = liveAvailabilityPolicy(), recovered = false, capacityPolicy?: CapacityPolicy): WorldActorEvent[] {
  const at = now.toISOString();
  // A batch can contain multiple probes for a host. Compare with the pending write too.
  const current = new Map(actors.map(a => [a.id, a.meta]));
  const rows: WorldActorEvent[] = [];
  const cpuPolicy = probes.some(p => p.cpuTicks) ? capacityPolicy ?? loadCapacityPolicy() : null;
  for (const p of probes) {
    // Match the registry owner (host wins over vm), including cloud rows outside legacy defaults.
    const kind = current.has(`host:${p.host}`) ? 'host'
      : current.has(`vm:${p.host}`) || (p.paid ?? isPaid(p.host)) ? 'vm' : 'host';
    const id = `${kind}:${p.host}`;
    const meta = current.get(id);
    const prev = prevFacts(meta);
    // HAND-WORKTREE-AGE-HYGIENE: a host whose disk stayed under hand_wt_age.hold after the hand tree pass is reserved (out of
    // hand placement and pregate) until the same pass releases it — the maintenance window's note wins when both hold.
    const disk = diskHoldOf(meta);
    const base = hostFacts(p, leases[p.host] ?? 0, at, inWindow(meta) || disk !== null, recovered && prev ? { ...prev, unreachableSince: null } : prev, policy);
    const next = disk && !inWindow(meta) ? { ...base, healthNote: `disk pressure — ${disk.why}`.slice(0, 160) } : base;
    // A probe without an answer clears the old reading: the row's stamp moves on, and a use from before would look fresh.
    const cpu = cpuRow(prev ?? { cpuUsed: num(meta?.cpuUsed), cpuTicks: readTicks(meta?.cpuTicks) }, p.reachable ? p.cpuTicks : null, p.ncpu, cpuPolicy);
    const observed = p.reachable && typeof p.ncpu === 'number' && Number.isFinite(p.ncpu) && p.ncpu > 0
      && typeof p.load1 === 'number' && Number.isFinite(p.load1) && p.load1 >= 0
      && typeof p.memAvailGb === 'number' && Number.isFinite(p.memAvailGb) && p.memAvailGb >= 0 && validDiskFreeMb(p.diskFreeMb);
    const capacity = observed ? {
      ...(meta?.capacity && typeof meta.capacity === 'object' ? meta.capacity : {}),
      cores: p.ncpu, load1: p.load1,
      ...(typeof p.memAvailGb === 'number' ? { memAvailGb: p.memAvailGb } : {}),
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
      if (!writeCapacity && (cpu?.cpuUsed ?? null) === num(meta?.cpuUsed) && age >= 0 && age < FACTS_REFRESH_MS
        && Object.entries(measured).every(([key, value]) => value === undefined || meta?.[key] === value)) continue;
      patch = { ...measured, factsAt, ...cpu, ...heartbeat };
    } else {
      if (!factsChanged(prev, { ...next, ...cpu }) && !writeCapacity) continue;
      patch = { ...next, ...cpu, ...heartbeat, ...(meta && 'diskFreeMb' in meta ? { diskFreeMb: next.diskFreeMb ?? null } : {}),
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
    if (rows.length) { try { debug.log('guardian.lease', 'host-facts-written', { rows: rows.length, unhealthy: rows.filter((r): r is WorldActorEvent => r.event === 'world-actor' && r.actor.meta?.health === 'unhealthy').map(r => r.actor.host).join(',') }); } catch { /* observe only */ } }
    return rows.filter(r => r.event === 'world-actor' && r.actor.meta?.factsAt !== undefined).length;
  } catch (e) {
    try { debug.log('guardian.lease', 'host-facts-write-failed', { error: (e as Error).message.slice(0, 200) }, { level: 'warn' }); } catch { /* observe only */ }
    if (recovered) throw e;
    return 0;
  }
}
