// RESOURCE-FACTS machine routing — «머신들도 원장에 의해서 라우팅되게» (CEO 11-27 10:5x).
// Candidates come from the facts (role ⊕ health ⊕ paid approval ⊕ never-HQ-for-heavy); the choice reuses the guardian's
// pure `pickHost` (least load/ncpu, local before paid). Lease availability: a host whose active host slot leases reached
// its RES capacity row is treated as reserved. A host marked unhealthy / reserved / declared off / paid-not-approved in the
// registry or the policy file disappears from every caller without a code change.
import { liveHqLoadPolicy } from '../../hq/load-policy.js';
import { probeHost, type HostProbe } from '../../guardian-agent/hosts.js';
import { hqNetworkDegraded } from './availability.js';
import { resourceFacts } from './facts.js';
import {
  liveHostSpreadPolicy, liveHostSpreadState, pickHostWithSpread, recordHostDispatch,
  type HostSpreadCandidate, type SpreadPolicy,
} from './host-spread.js';
import type { HostFact, HostRole, ResourceFacts } from './types.js';
import { selectFrom, tryHostTagSchema, type HostTagSchema } from './host-tags.js';
import { capacityRouteOrder, loadCapacityPolicy, validDiskFreeMb, type CapacityPolicy } from './capacity.js';

export const ROUTE_PURPOSES = ['pregate', 'full-gate', 'tsc', 'test-run', 'ta-launch', 'hand-placement', 'review', 'burst'] as const;
export type RoutePurpose = typeof ROUTE_PURPOSES[number];
export const isRoutePurpose = (v: unknown): v is RoutePurpose => typeof v === 'string' && (ROUTE_PURPOSES as readonly string[]).includes(v);

export const PURPOSE_ROLE: Readonly<Record<RoutePurpose, HostRole>> = {
  pregate: 'gate', 'full-gate': 'gate', tsc: 'gate', 'test-run': 'test', 'ta-launch': 'hand', 'hand-placement': 'hand', review: 'review', burst: 'burst',
};
/** Purposes that are heavy (never on the HQ host whatever its roles say). */
const HEAVY: ReadonlySet<RoutePurpose> = new Set(['pregate', 'full-gate', 'tsc', 'test-run', 'review', 'burst']);

/** Pure: the hosts the guardian pulse probes — every host the facts know that is not the HQ: each unpaid (capacity) host,
 *  whatever its health (an unhealthy or reserved one must be able to come back by itself — CLOUD-HQ-FORMAL: no office host
 *  list), then every paid VM the facts approve and do not reserve (VM-ROLES 12-02 · 대표 «부하 분산을 위해서 vm 에 역할을
 *  나눠주세요»: an approved VM with no load row counted «unmeasured → 1 slot»). A reserved VM (standby · stopped) is not
 *  probed: no ssh timeout per pulse. The HQ host is never added (it is probed locally by whoever needs it). */
export function pulseProbeHosts(facts: ReadonlyArray<Pick<HostFact, 'host' | 'paid' | 'paidApproved' | 'health' | 'hq'>>): string[] {
  const capacity = facts.filter(f => !f.paid && !f.hq).map(f => f.host);
  const vms = facts.filter(f => f.paid && f.paidApproved && f.health !== 'reserved' && !f.hq).map(f => f.host);
  return [...new Set([...capacity, ...vms])];
}

/** Pure: the hosts the guardian sanitizes (orphan reap · baseline) — every unpaid host and the HQ (its orphans are reaped
 *  too, though it never takes heavy work). Replaces the office host list (CLOUD-HQ-FORMAL). */
export function sanitizeHosts(facts: ReadonlyArray<Pick<HostFact, 'host' | 'paid' | 'hq'>>): string[] {
  return [...new Set([...facts.filter(f => !f.paid).map(f => f.host), ...facts.filter(f => f.hq).map(f => f.host)])];
}

/** GUARDIAN-PULSE-BUDGET (12-06 13:2x · the pulse timed out 6× in a row): pure — the hosts a per-host ssh sweep (reap ps ⊕ registry ·
 *  hand-disk) may touch this pulse. A host this pulse's probe found unreachable (tailnet offline · ssh refused · probe timeout) is
 *  skipped: 13 retired spot rows answered nothing and cost ConnectTimeout × 3 sweeps each (218 s of a 600 s budget). A host the
 *  probe did not cover keeps its turn (the probe set is narrower than the sanitize set — HQ · local). The next pulse re-probes. */
export function reachableForSweep(hosts: readonly string[], probes: ReadonlyArray<{ readonly host: string; readonly reachable: boolean }> | null): { hosts: string[]; skipped: string[] } {
  if (!probes) return { hosts: [...hosts], skipped: [] };
  const down = new Set(probes.filter(p => !p.reachable).map(p => p.host));
  return { hosts: hosts.filter(h => !down.has(h)), skipped: hosts.filter(h => down.has(h)) };
}

export interface Eligibility { readonly host: string; readonly ok: boolean; readonly why: string; readonly fact: HostFact }

/** `user@HOST` and case variants name the same host fact. */
function findHost(target: string, facts: ResourceFacts): HostFact | undefined {
  const host = target.slice(target.lastIndexOf('@') + 1).toLowerCase();
  return facts.hosts.find(f => f.host.toLowerCase() === host);
}

/** RESERVED-HOST (M4 R1): why this host takes no new work (any purpose) · null = not held. Existing work is left alone —
 *  callers that admit new work (capsule · gate · pool · spot start) ask this once before they place. */
export function newWorkHold(target: string, facts: ResourceFacts = resourceFacts()): string | null {
  const f = findHost(target, facts);
  return f && f.health === 'reserved' ? `reserved${f.note ? ` (${f.note})` : ''}` : null;
}

/** SPOT-BOOT-REPO-MISSING-QUARANTINE: placement lanes that must not see a spot before its boot push probe passes. */
const BOOT_GATED: ReadonlySet<RoutePurpose> = new Set(['pregate', 'tsc']);
export const REPO_MISSING_QUARANTINE_AFTER = 2;

/** Pure: only a spot with a recorded repository failure leaves placement.
 *  Permanent hosts and an absent or unfinished probe keep their existing admission. */
export function bootPushBlocks(f: Pick<HostFact, 'host' | 'preemptible' | 'bootPush' | 'repoMissingStreak'>): string | null {
  const spot = f.preemptible === true || f.host.startsWith('spot-');
  if (!spot) return null;
  if ((f.repoMissingStreak ?? 0) > 0 || f.bootPush === 'missing') return 'repository does not exist';
  return null;
}

/** Pure: N consecutive repository-missing failures quarantine the host (`off`) and ask GUARDIAN for a replacement. */
export function repoMissingQuarantine(streak: number, after = REPO_MISSING_QUARANTINE_AFTER): { state: 'off'; replace: true } | null {
  return streak > 0 && streak >= after ? { state: 'off', replace: true } : null;
}

export interface RepoMissingQuarantineRecord { readonly host: string; readonly state: 'off'; readonly replace: true; readonly reason: string }

/** Pure: hosts whose recorded streak reached N. The caller writes one `off` row each; this never touches a ledger. */
export function repoMissingQuarantineRecords(
  hosts: readonly Pick<HostFact, 'host' | 'repoMissingStreak'>[],
  after = REPO_MISSING_QUARANTINE_AFTER,
): RepoMissingQuarantineRecord[] {
  return hosts.flatMap(h => {
    const q = repoMissingQuarantine(h.repoMissingStreak ?? 0, after);
    return q ? [{ host: h.host, ...q, reason: 'repository does not exist' }] : [];
  });
}

/** Pure: is this host routable for the purpose, and why not. */
export function eligibility(f: HostFact, purpose: RoutePurpose, schema: HostTagSchema | null = tryHostTagSchema()): Eligibility {
  const role = PURPOSE_ROLE[purpose];
  const no = (why: string): Eligibility => ({ host: f.host, ok: false, why, fact: f });
  // Unknown classes are worker-only until explicitly declared HQ-essential.
  if (f.hq && !liveHqLoadPolicy()?.essential.includes(purpose)) return no('HQ is reserved for essential workloads');
  if (f.state && f.state !== 'active') return no(`registry state ${f.state}`);
  if (purpose === 'tsc' && f.registryHealth && f.registryHealth !== 'ready') return no(`registry health ${f.registryHealth}`);
  // HOSTS-FROM-REGISTRY-TAGS: a purpose the schema maps to a tag (purpose_tags · tsc → role:test-shard) selects by that tag.
  const tag = f.tags ? schema?.purposeTags[purpose] : undefined;
  if (tag) { if (!f.tags!.includes(tag)) return no(`no tag ${tag}`); }
  else if (!f.roles.includes(role)) return no(`no role ${role}`);
  if (f.health === 'unhealthy') return no(`unhealthy${f.note ? ` (${f.note})` : ''}`);
  if (f.health === 'reserved') return no(`reserved${f.note ? ` (${f.note})` : ''}`);
  if (BOOT_GATED.has(purpose)) { const boot = bootPushBlocks(f); if (boot) return no(boot); }
  // A paid VM is routed only once OP/RES approved it in the registry or policy — no caller flag bypasses that.
  if (f.paid && !f.paidApproved) return no('paid VM not approved');
  return { host: f.host, ok: true, why: `role ${role} · ${f.health} · ${f.source}`, fact: f };
}

/** Routable hosts for a purpose; pregate additionally probes disk. Light purposes in priority order; heavy ones (HOST-CAPACITY-ORDER ·
 *  대표 12-04 07:13) in capacity order over the guardian's facts — room first, unmeasured in priority order, busy last (routed away,
 *  never dropped). `capacity: null` = priority order (no policy readable). Sync — for callers that only need the list. */
export function hostsFor(purpose: RoutePurpose, opts: { exclude?: readonly string[]; facts?: ResourceFacts; capacity?: CapacityPolicy | null; nowMs?: number; probe?: (host: string) => HostProbe } = {}): string[] {
  const facts = opts.facts ?? resourceFacts({ fresh: purpose === 'tsc' });
  const ex = new Set((opts.exclude ?? []).map(h => h.toLowerCase()));
  const probe = opts.probe ?? routingProbe(purpose);
  const ok = facts.hosts.filter(f => !ex.has(f.host.toLowerCase()) && eligibility(f, purpose).ok && pregateDiskAllowed(f.host, purpose, probe, f.diskFreeMb));
  if (!HEAVY.has(purpose)) return ok.map(f => f.host);
  const pol = opts.capacity !== undefined ? opts.capacity : liveCapacityPolicy();
  return pol ? capacityRouteOrder(ok, pol, opts.nowMs ?? Date.now()) : ok.map(f => f.host);
}
let capCache: { at: number; pol: CapacityPolicy | null } | null = null;
/** The capacity policy (graphs/policies/land-checks-remote.yaml) · read at most once a minute · null = unreadable. */
function liveCapacityPolicy(): CapacityPolicy | null {
  const now = Date.now();
  if (capCache && now - capCache.at < 60_000) return capCache.pol;
  let pol: CapacityPolicy | null = null;
  try { pol = loadCapacityPolicy(); } catch { pol = null; }
  capCache = { at: now, pol };
  return pol;
}

/** HOSTS-FROM-REGISTRY-TAGS: the active hosts a tag selector picks (e.g. `role:codex-mirror` · `cloud:aws billing:spot`) —
 *  state:active ⊕ health:ready implied unless named. The one way a consumer asks «which hosts do X» (no fixed list). */
export function hostsByTag(selector: string, opts: { facts?: ResourceFacts; schema?: HostTagSchema | null; includeRetired?: boolean } = {}): string[] {
  const facts = opts.facts ?? resourceFacts({ fresh: true });
  const schema = opts.schema !== undefined ? opts.schema : tryHostTagSchema();
  // A paid VM nobody approved is never used — the same rule every purpose route keeps (eligibility).
  const all = [...facts.hosts, ...(opts.includeRetired ? facts.retiredHosts ?? [] : [])].filter(h => !h.paid || h.paidApproved);
  return selectFrom(all.map(h => ({ ...h, tags: h.tags ?? [], state: h.state ?? 'active', registryHealth: h.registryHealth ?? 'ready' })), selector, schema).map(h => h.host);
}

/** Roles that make a host a worker (a place a mirror lease, a rail catch-up or a gate run may target). */
export const WORKER_ROLES: readonly HostRole[] = ['gate', 'test', 'hand', 'review'];

/** Pure over facts: every worker host the world registry knows — any worker role ⊕ health `healthy` ⊕ never the HQ ⊕
 *  a paid VM only once approved. GUARDIAN-SPOT-WORKERS (CEO 12-04 06:39): a disposable spot host the guardian registers
 *  (`spot-aws-*` · `spot-gcp-*`) is usable wherever a permanent worker is — no caller keeps its own host list. */
export function workerHosts(opts: { facts?: ResourceFacts } = {}): string[] {
  const facts = opts.facts ?? resourceFacts();
  return facts.hosts.filter(f => !f.hq && f.health === 'healthy' && (!f.paid || f.paidApproved)
    && !bootPushBlocks(f) && f.roles.some(r => WORKER_ROLES.includes(r))).map(f => f.host);
}

/** Pure: may this host be used for the purpose (e.g. a `--host` the caller was given)? */
export function hostAllowed(host: string, purpose: RoutePurpose, facts: ResourceFacts = resourceFacts()): Eligibility | null {
  const f = findHost(host, facts);
  return f ? eligibility(f, purpose) : null;
}

/** Hosts whose active host slot leases reached their RES capacity (live read · never throws). */
export function leaseFullHosts(ledgerPath?: string): Set<string> {
  try {
    const r = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
    const events = r.readResourceLedger(ledgerPath ?? r.resourceLedgerPath());
    const active = new Map<string, number>();
    for (const l of r.slotLeaseRecords(events)) if (l.kind === 'host' && l.state === 'active') active.set(l.host, (active.get(l.host) ?? 0) + 1);
    const full = new Set<string>();
    for (const [host, n] of active) { const cap = r.latestSlotCapacityPolicy(events, 'host', host)?.capacity; if (cap !== undefined && n >= cap) full.add(host); }
    return full;
  } catch { return new Set(); }
}

export interface PickOptions {
  readonly exclude?: readonly string[];
  /** Minimum free cores (ncpu − load1) the host must have. */
  readonly needCpu?: number;
  readonly facts?: ResourceFacts;
  /** Probe override (tests / sims); default = guardian probeHost (local or one ssh, 10 s). */
  readonly probe?: (host: string) => HostProbe;
  /** Lease-full hosts override; default = live ledger read. */
  readonly leaseFull?: ReadonlySet<string>;
  /** PREGATE-HOST-SPREAD: active/in-flight job counts per host (override for tests; default = live RES + dispatch ledger). */
  readonly inflight?: Readonly<Record<string, number>>;
  /** PREGATE-HOST-SPREAD: measured per-host slot capacities (override for tests; default = live RES ledger). */
  readonly capacities?: Readonly<Record<string, number>>;
  /** PREGATE-HOST-SPREAD: spread policy override (default = graphs/policies/pregate-host-spread.yaml). */
  readonly spreadPolicy?: SpreadPolicy;
  /** State root for burst dispatch ledger (default = effectiveInstanceRoot when live). */
  readonly stateRoot?: string;
  /** Record chosen host into burst dispatch ledger so concurrent picks spread (default = true when live). */
  readonly recordDispatch?: boolean;
  /** Clock override (tests). */
  readonly nowMs?: number;
}

export interface PickResult {
  readonly purpose: RoutePurpose;
  readonly host: string | null;
  readonly why: string;
  readonly candidates: readonly string[];
  readonly skipped: ReadonlyArray<{ host: string; why: string }>;
  readonly ranked: ReadonlyArray<{ host: string; ratio: number }>;
  readonly warnings: readonly string[];
}

/** Pick one host for a purpose: facts → candidates → live probe → load/capacity/in-flight spread. Never throws. */
export function pickHost(purpose: RoutePurpose, opts: PickOptions = {}): PickResult {
  const facts = opts.facts ?? resourceFacts();
  const ex = new Set((opts.exclude ?? []).map(h => h.toLowerCase()));
  const skipped: Array<{ host: string; why: string }> = [];
  const cands: HostFact[] = [];
  for (const f of facts.hosts) {
    if (ex.has(f.host.toLowerCase())) { skipped.push({ host: f.host, why: 'excluded by caller' }); continue; }
    const e = eligibility(f, purpose);
    if (e.ok) cands.push(f); else skipped.push({ host: f.host, why: e.why });
  }
  const policy = opts.spreadPolicy ?? liveHostSpreadPolicy();
  const isLive = !opts.probe || opts.stateRoot !== undefined;
  const liveState = isLive
    ? liveHostSpreadState({
        ...(opts.stateRoot ? { stateRoot: opts.stateRoot } : {}),
        purpose,
        windowSec: policy.dispatchWindowSec,
        ...(opts.nowMs !== undefined ? { nowMs: opts.nowMs } : {}),
      })
    : { capacities: {}, inflight: {}, leaseFull: new Set<string>() };
  const leaseFull = opts.leaseFull ?? (isLive ? liveState.leaseFull : leaseFullHosts());
  const inflightMap = opts.inflight ?? liveState.inflight;
  const capMap = opts.capacities ?? liveState.capacities;
  const holdPool = purpose === 'pregate' && hqNetworkDegraded(opts.stateRoot);
  const probe = opts.probe ?? (holdPool ? degradedProbe : probeHost);
  const spreadCandidates: HostSpreadCandidate[] = cands.map(f => {
    let p: HostProbe;
    try { p = probe(f.host); } catch (e) { p = { host: f.host, reachable: false, load1: null, ncpu: null, why: (e as Error).message }; }
    if (holdPool && !p.reachable && f.load1 != null && f.ncpu != null) {
      p = { ...p, reachable: true, load1: f.load1, ncpu: f.ncpu, diskFreeMb: f.diskFreeMb };
    }
    const ncpu = p.ncpu ?? f.ncpu;
    const tooSmall = opts.needCpu !== undefined && p.load1 !== null && ncpu !== null && ncpu - p.load1 < opts.needCpu;
    const diskFreeMb = p.reachable && validDiskFreeMb(p.diskFreeMb) ? p.diskFreeMb : f.diskFreeMb;
    const diskUnknown = purpose === 'pregate' && !validDiskFreeMb(diskFreeMb);
    const diskLow = purpose === 'pregate' && validDiskFreeMb(diskFreeMb) && diskFreeMb < policy.minDiskFreeMb;
    if (p.reachable && diskUnknown) skipped.push({ host: f.host, why: 'disk free measurement unavailable' });
    if (p.reachable && diskLow) skipped.push({ host: f.host, why: `disk free ${diskFreeMb!.toFixed(1)} MiB < need ${policy.minDiskFreeMb} MiB` });
    if (tooSmall) skipped.push({ host: f.host, why: `free cpu ${(ncpu! - p.load1!).toFixed(1)} < need ${opts.needCpu}` });
    if (leaseFull.has(f.host)) skipped.push({ host: f.host, why: 'host leases at capacity' });
    if (!p.reachable) skipped.push({ host: f.host, why: `unreachable${p.why ? ` (${p.why})` : ''}` });
    return {
      host: f.host,
      roles: f.roles,
      paid: f.paid,
      hq: f.hq,
      reachable: p.reachable,
      reserved: tooSmall || diskUnknown || diskLow || leaseFull.has(f.host),
      load1: p.load1,
      ncpu,
      inflight: inflightMap[f.host] ?? 0,
      capacity: capMap[f.host] ?? null,
      priority: f.priority,
    };
  });
  const g = pickHostWithSpread(spreadCandidates, purpose, policy);
  const shouldRecord = opts.recordDispatch ?? isLive;
  if (g.host && shouldRecord) {
    recordHostDispatch(g.host, purpose, {
      ...(opts.stateRoot ? { stateRoot: opts.stateRoot } : {}),
      ...(opts.nowMs !== undefined ? { nowMs: opts.nowMs } : {}),
    });
  }
  return {
    purpose, host: g.host, why: g.host ? g.why : `no host for ${purpose}: ${skipped.map(s => `${s.host}:${s.why}`).join(' · ') || 'no candidates'}`,
    candidates: cands.map(f => f.host), skipped, ranked: g.ranked.map(x => ({ host: x.host, ratio: x.ratio })), warnings: facts.warnings,
  };
}

const degradedProbe = (host: string): HostProbe =>
  ({ host, reachable: false, load1: null, ncpu: null, why: 'HQ network degraded' });

function routingProbe(purpose: RoutePurpose): (host: string) => HostProbe {
  return purpose === 'pregate' && hqNetworkDegraded() ? degradedProbe : probeHost;
}

function pregateDiskAllowed(host: string, purpose: RoutePurpose, probe: (host: string) => HostProbe = probeHost, lastDiskFreeMb?: number | null): boolean {
  if (purpose !== 'pregate') return true;
  let diskFreeMb = lastDiskFreeMb;
  try {
    const p = probe(host);
    if (p.reachable && validDiskFreeMb(p.diskFreeMb)) diskFreeMb = p.diskFreeMb;
  } catch { /* keep the previous measurement */ }
  return validDiskFreeMb(diskFreeMb) && diskFreeMb >= liveHostSpreadPolicy().minDiskFreeMb;
}

/** Keep caller-supplied hosts unless registry eligibility or pregate disk safety rules them out. */
export function filterRoutable(hosts: readonly string[], purpose: RoutePurpose, facts: ResourceFacts = resourceFacts(), probe = routingProbe(purpose)): string[] {
  return hosts.filter(h => { const e = hostAllowed(h, purpose, facts); return (e === null || e.ok) && pregateDiskAllowed(h, purpose, probe, e?.fact.diskFreeMb); });
}

/** Paid VMs the facts know (approved or not) with the role the purpose needs — for callers that *propose* a cloud start. */
export function paidHostsFor(purpose: RoutePurpose, facts: ResourceFacts = resourceFacts()): string[] {
  const role = PURPOSE_ROLE[purpose];
  return facts.hosts.filter(f => f.paid && f.health !== 'unhealthy' && f.health !== 'reserved' && (f.roles.includes(role) || f.roles.includes('burst'))).map(f => f.host);
}

/** Every non-paid host the facts know (any role) — inventories / dashboards. */
export function localHosts(facts: ResourceFacts = resourceFacts()): string[] {
  return facts.hosts.filter(f => !f.paid).map(f => f.host);
}

/** The HQ host(s) — heavy work never runs there. */
export function hqHosts(facts: ResourceFacts = resourceFacts()): string[] {
  return facts.hosts.filter(f => f.hq).map(f => f.host);
}
