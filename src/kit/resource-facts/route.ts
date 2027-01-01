// RESOURCE-FACTS machine routing — «머신들도 원장에 의해서 라우팅되게» (CEO 11-27 10:5x).
// Candidates come from the facts (role ⊕ health ⊕ paid approval ⊕ never-HQ-for-heavy); the choice reuses the guardian's
// pure `pickHost` (least load/ncpu, local before paid). Lease availability: a host whose active host slot leases reached
// its RES capacity row is treated as reserved. A host marked unhealthy / reserved / declared off / paid-not-approved in the
// registry or the policy file disappears from every caller without a code change.
import { ROUTE_PURPOSES } from './route-purposes.js';
import { hostSeat } from './host-seat.js';
import { registryBlock, healthBlock } from './placement-health.js';
import { bootPushBlocks } from './boot-quarantine.js';
import { liveReadinessGate, readinessBlocks, readinessCurrent } from '../host-readiness/index.js';
import { readinessPending } from '../host-readiness/inflight.js';
import { canaryProbeHeld } from '../../worker/canary-probe-hold.js';
export {
  bootPushBlocks,
  repoMissingQuarantine,
  repoMissingQuarantineRecords,
  REPO_MISSING_QUARANTINE_AFTER,
  type RepoMissingQuarantineRecord,
} from './boot-quarantine.js';
export { pulseProbeHosts, sanitizeHosts, reachableForSweep } from './sweep-hosts.js';
import { liveHqLoadPolicy } from '../../hq/load-policy.js';
import { hostSeenGeneration } from '../../hq/host-seen.js';
import { heldHqGeneration } from '../../hq/hq.js';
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
import { eligibleKnob, eligibleOverride } from './cap-knobs.js';
import { barredGateHostSet, landingGateHostSet } from './check-pool.js';
import { readSpotOnboardFailures, type SpotOnboardFailure } from '../res-organs/world-rows-live.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';

export { ROUTE_PURPOSES } from './route-purposes.js';
export type RoutePurpose = typeof ROUTE_PURPOSES[number];
/** The routes the gate desk borrows judge bodies from. The evidence door admits a desk-reserved host by the same list, so a host
 *  the desk may pick is never refused at the door (E4-RESERVED-HOST-ROUTE). */
export const JUDGE_BODY_PURPOSES = ['pregate', 'hand-placement'] as const satisfies readonly RoutePurpose[];
export const isRoutePurpose = (v: unknown): v is RoutePurpose => typeof v === 'string' && (ROUTE_PURPOSES as readonly string[]).includes(v);

export const PURPOSE_ROLE: Readonly<Record<RoutePurpose, HostRole>> = {
  'cheap-check': 'hand', pregate: 'gate', 'full-gate': 'gate', tsc: 'gate', 'test-run': 'test', 'ta-launch': 'hand', 'hand-placement': 'hand', review: 'review', burst: 'burst',
};
/** CHEAP-CHECK-ON-TEST-HOSTS: a cheap check only runs tests, so a test host serves it too. Asking for `hand` alone kept every spot out from
 *  12-22 05:47 on: a spot without a brain key never gets that role, and the check needs no brain. */
const ALSO_SERVES: Partial<Record<RoutePurpose, HostRole>> = { 'cheap-check': 'test' };
export const servesPurpose = (roles: readonly string[], purpose: RoutePurpose): boolean =>
  roles.includes(PURPOSE_ROLE[purpose]) || (ALSO_SERVES[purpose] !== undefined && roles.includes(ALSO_SERVES[purpose]));
/** Purposes that are heavy (never on the HQ host whatever its roles say). */
const HEAVY: ReadonlySet<RoutePurpose> = new Set(['pregate', 'cheap-check', 'full-gate', 'tsc', 'test-run', 'review', 'burst']);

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
  if (f?.health === 'reserved') return `reserved${f.note ? ` (${f.note})` : ''}`;
  const host = target.slice(target.lastIndexOf('@') + 1).toLowerCase();
  if (readinessPending(host)) return 'readiness measurement pending';
  const reservation = facts.activeReservations?.find(row => row.host === host);
  if (reservation) return `reserved (reservation: ${reservation.reason}${reservation.device ? ` (${reservation.device})` : ''})`;
  const seat = hostSeat(effectiveInstanceRoot(), host);
  return seat ? `reserved (${seat} running)` : null;
}

/** Purposes gated by the spot boot repository probe. */
const BOOT_GATED: ReadonlySet<RoutePurpose> = new Set(['pregate', 'cheap-check', 'tsc']);
/** Hand placement purposes that must honor guardian spot-onboard failure receipts. */
/** This server's readiness was measured after `at` and nothing of its preparation is missing. A time that cannot be read is no later one. */
function readySince(f: HostFact, at: string): boolean {
  const { spotOnboardBlock } = require('../onboard-done/index.js') as typeof import('../onboard-done/index.js');
  return Date.parse(readinessCurrent(f)?.at ?? '') > Date.parse(at) && spotOnboardBlock(f) === null;
}
const ONBOARD_GATED_HAND: ReadonlySet<RoutePurpose> = new Set(['hand-placement', 'ta-launch']);

export const onboardStateRoot = (stateRoot?: string): string => stateRoot ?? (process.env.ELANOUS_STATE_DIR?.trim() || effectiveInstanceRoot());

/** Pure: is this host routable for the purpose, and why not. */
export function eligibility(f: HostFact, purpose: RoutePurpose, schema: HostTagSchema | null = tryHostTagSchema(), gate = liveReadinessGate(), nowMs = Date.now(), opts?: { stateRoot?: string; onboardFailures?: ReadonlyMap<string, SpotOnboardFailure> }): Eligibility {
  const role = PURPOSE_ROLE[purpose];
  const no = (why: string): Eligibility => ({ host: f.host, ok: false, why, fact: f });
  if (purpose === 'ta-launch' && f.tags?.includes('role:judge-body')) return no('Judge body has not drained');
  // Unknown classes are worker-only until explicitly declared HQ-essential.
  if (f.hq && !liveHqLoadPolicy()?.essential.includes(purpose)) return no('HQ is reserved for essential workloads');
  const registryBlockReason = registryBlock(f, purpose);
  if (registryBlockReason) {
    // Preserve the actionable reservation reason while still blocking the host.
    if (registryBlockReason === 'registry health degraded' && f.health === 'reserved' && f.note === 'maintenance window') return no('reserved (maintenance window)');
    return no(registryBlockReason);
  }
  // GUARDIAN-CAPACITY-KNOBS-IN-LEDGER: GUARDIAN's per-purpose knob in the host's registry row (eligible.<purpose>) decides
  // admission over the role/tag — 0 = never, 1 = admitted without the role · health · state · HQ · paid approval still apply.
  const pinned = eligibleOverride(f, purpose);
  if (pinned === false) return no(`ledger ${eligibleKnob(purpose)}=0`);
  // HOSTS-FROM-REGISTRY-TAGS: a purpose the schema maps to a tag (purpose_tags · tsc → role:test-shard) selects by that tag.
  const tag = f.tags ? schema?.purposeTags[purpose] : undefined;
  if (pinned) { /* admitted by the ledger knob */ }
  else if (tag) { if (!f.tags!.includes(tag)) return no(`no tag ${tag}`); }
  else if (!servesPurpose(f.roles, purpose)) return no(`no role ${role}`);
  const healthBlockReason = healthBlock(f);
  if (healthBlockReason) return no(healthBlockReason);
  if (f.roomHold?.stops.includes(purpose) && Date.parse(f.roomHold.until) > nowMs) return no(`short of room: ${f.roomHold.why}`);
  if (BOOT_GATED.has(purpose)) { const boot = bootPushBlocks(f); if (boot) return no(boot); }
  // HOST-READINESS-GATE: a host enters a placement lane only after GUARDIAN's readiness probe passed (graphs/policies/host-readiness.yaml)
  // RESOURCE-READINESS-CONTRACT: ⊕ the role checks graphs/policies/resource-readiness.yaml names for this lane (one row · one rule)
  if (readinessPending(f.host, opts?.stateRoot)) return no('readiness measurement pending');
  if (canaryProbeHeld(onboardStateRoot(opts?.stateRoot), f.host, nowMs)) return no('canary probe hold');
  { const why = readinessBlocks(f, purpose, gate.policy, gate.done, gate.contract, nowMs); if (why) return no(why); }
  if (ONBOARD_GATED_HAND.has(purpose)) {
    const failures = opts?.onboardFailures ?? readSpotOnboardFailures(onboardStateRoot(opts?.stateRoot));
    const fail = failures.get(f.host);
    // ONBOARD-FAILURE-ENDS-WHEN-READY (12-29: a server that measured ready every few minutes took no body for 19 hours, for one failed start the
    // day before, when its registry was degraded). The server's own check, measured after the failure and passed for its lanes, ends it.
    if (fail && !readySince(f, fail.at)) return no(`spot-onboard failed (${fail.line})`);
  }
  // A paid VM is routed only once OP/RES approved it in the registry or policy — no caller flag bypasses that.
  if (f.paid && !f.paidApproved) return no('paid VM not approved');
  return { host: f.host, ok: true, why: `${pinned ? `ledger ${eligibleKnob(purpose)}=1` : `role ${role}`} · ${f.health} · ${f.source}`, fact: f };
}

function movedHostsForPurpose(purpose: RoutePurpose, hosts: readonly HostFact[], stateRoot?: string, nowMs?: number): Set<string> {
  return (purpose === 'pregate' || purpose === 'cheap-check')
    ? (purpose === 'pregate' ? barredGateHostSet : landingGateHostSet)(hosts, { ...(stateRoot ? { stateRoot } : {}), ...(nowMs !== undefined ? { nowMs } : {}) })
    : new Set<string>();
}

function routedEligibility(
  f: HostFact,
  purpose: RoutePurpose,
  moved: ReadonlySet<string>,
  nowMs?: number,
  eligOpts?: { stateRoot?: string; onboardFailures?: ReadonlyMap<string, SpotOnboardFailure> },
): Eligibility {
  const isMoved = moved.has(f.host.toLowerCase());
  if (purpose === 'pregate' && isMoved) {
    return { host: f.host, ok: false, why: 'moved to cheap-check pool', fact: f };
  }
  const candidate = purpose === 'cheap-check' && isMoved && !f.roles.includes('hand')
    ? { ...f, roles: [...f.roles, 'hand' as const] }
    : f;
  return eligibility(candidate, purpose, undefined, undefined, nowMs, eligOpts);
}

/** Routable hosts for a purpose; pregate additionally probes disk. Light purposes in priority order; heavy ones (HOST-CAPACITY-ORDER ·
 *  대표 12-04 07:13) in capacity order over the guardian's facts — room first, unmeasured in priority order, busy last (routed away,
 *  never dropped). `capacity: null` = priority order (no policy readable). Sync — for callers that only need the list. */
export function hostsFor(purpose: RoutePurpose, opts: { exclude?: readonly string[]; facts?: Pick<ResourceFacts, 'hosts'>; onIneligible?: (row: Eligibility) => void; capacity?: CapacityPolicy | null; nowMs?: number; probe?: (host: string) => HostProbe; hqSeen?: (host: string) => number | null; hqOwn?: () => number | null; stateRoot?: string } = {}): string[] {
  const facts = opts.facts ?? resourceFacts({ fresh: purpose === 'tsc' });
  const ex = new Set((opts.exclude ?? []).map(h => h.toLowerCase()));
  const probe = opts.probe ?? routingProbe(purpose);
  const onboardFailures = ONBOARD_GATED_HAND.has(purpose) ? readSpotOnboardFailures(onboardStateRoot(opts.stateRoot)) : undefined;
  const moved = movedHostsForPurpose(purpose, facts.hosts, opts.stateRoot, opts.nowMs);
  const hqRefuses = hqGenerationGate(opts);
  const ok = facts.hosts.filter(f => {
    if (ex.has(f.host.toLowerCase())) return false;
    const row = routedEligibility(f, purpose, moved, opts.nowMs, { onboardFailures, ...(opts.stateRoot ? { stateRoot: opts.stateRoot } : {}) });
    if (!row.ok) opts.onIneligible?.(row);
    if (!row.ok) return false;
    const refused = purpose === 'ta-launch' ? hqRefuses(f) : null;
    if (refused) {
      opts.onIneligible?.({ host: f.host, ok: false, why: refused, fact: f });
      return false;
    }
    return pregateDiskAllowed(f.host, purpose, probe, f, opts.nowMs);
  });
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
  return selectFrom(all.map(h => ({ ...h, tags: h.tags ?? [], state: h.state ?? 'active', registryHealth: h.registryHealth ?? 'unmeasured' })), selector, schema).map(h => h.host);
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

/** RESOURCE-READINESS-CONTRACT: hosts of `purpose` that also pass a NAMED lane of the contract (e.g. release-prepare over full-gate
 *  hosts) · a caller-given list (`--hosts`) passes the same door — no list bypasses readiness. `refused` = host → why. */
export function laneHosts(lane: string, hosts: readonly string[], facts: ResourceFacts = resourceFacts({ fresh: true })): { ok: string[]; refused: Record<string, string> } {
  const gate = liveReadinessGate(); const ok: string[] = []; const refused: Record<string, string> = {};
  for (const h of hosts) {
    const f = findHost(h, facts);
    const why = !f ? 'not in the world ledger' : readinessPending(f.host) ? 'readiness measurement pending' : readinessBlocks(f, lane, gate.policy, gate.done, gate.contract);
    if (why) refused[h] = why; else ok.push(h);
  }
  return { ok, refused };
}

/** Pure: may this host be used for the purpose (e.g. a `--host` the caller was given)? */
export function hostAllowed(host: string, purpose: RoutePurpose, facts: ResourceFacts = resourceFacts(), nowMs?: number, stateRoot?: string): Eligibility | null {
  const f = findHost(host, facts);
  if (!f) return null;
  return routedEligibility(f, purpose, movedHostsForPurpose(purpose, facts.hosts, stateRoot, nowMs), nowMs, stateRoot ? { stateRoot } : undefined);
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

/** Why a worker takes no fleet work from this HQ · null = it may. The number is the one its readiness check read (12-25: every pick asked nine
 *  servers one after the other, 25 s, and no rented one had a number, so the fleet had one server for 85 minutes). Only a row from before the
 *  number was kept is asked over ssh. A worker that saw a higher number has met a newer HQ: this one is the old one. */
function hqGenerationGate(opts: { hqSeen?: (host: string) => number | null; hqOwn?: () => number | null }): (f: HostFact) => string | null {
  let mine: number | null | undefined;
  return f => {
    let n: number | null = null;
    try { n = opts.hqSeen ? opts.hqSeen(f.host) : readinessCurrent(f)?.hqGeneration ?? hostSeenGeneration(f.host); } catch { /* unknown */ }
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0) return 'HQ generation unknown or never seen';
    if (mine === undefined) try { mine = opts.hqOwn ? opts.hqOwn() : heldHqGeneration(); } catch { mine = null; }
    return mine !== null && n > mine ? `the host saw HQ generation ${n}, this HQ is ${mine}` : null;
  };
}

export interface PickOptions {
  /** Outside-boundary override for host-local HQ observation. */
  readonly hqSeen?: (host: string) => number | null;
  /** The generation of the HQ that asks (tests); default = the lease this machine holds, null when it holds none. */
  readonly hqOwn?: () => number | null;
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
  const moved = movedHostsForPurpose(purpose, facts.hosts, opts.stateRoot, opts.nowMs);
  const hqRefuses = hqGenerationGate(opts);
  for (const f of facts.hosts) {
    if (ex.has(f.host.toLowerCase())) { skipped.push({ host: f.host, why: 'excluded by caller' }); continue; }
    const e = routedEligibility(f, purpose, moved, opts.nowMs, opts.stateRoot ? { stateRoot: opts.stateRoot } : undefined);
    if (!e.ok) { skipped.push({ host: f.host, why: e.why }); continue; }
    const refused = purpose === 'ta-launch' ? hqRefuses(f) : null;
    if (refused) { skipped.push({ host: f.host, why: refused }); continue; }
    cands.push(f);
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
    const recorded = recordHostDispatch(g.host, purpose, {
      ...(opts.stateRoot ? { stateRoot: opts.stateRoot } : {}),
      ...(opts.nowMs !== undefined ? { nowMs: opts.nowMs } : {}),
    });
    if (!recorded) return {
      purpose, host: null, why: 'host selection could not be recorded',
      candidates: cands.map(f => f.host), skipped, ranked: g.ranked.map(x => ({ host: x.host, ratio: x.ratio })), warnings: facts.warnings,
    };
  }
  const why = g.host
    ? (facts.fallbackAgeMin !== undefined ? `${g.why} · cached ledger ${facts.fallbackAgeMin} min ago` : g.why)
    : `no host for ${purpose}: ${skipped.map(s => `${s.host}:${s.why}`).join(' · ') || 'no candidates'}`;
  return {
    purpose, host: g.host, why,
    candidates: cands.map(f => f.host), skipped, ranked: g.ranked.map(x => ({ host: x.host, ratio: x.ratio })), warnings: facts.warnings,
  };
}

const degradedProbe = (host: string): HostProbe =>
  ({ host, reachable: false, load1: null, ncpu: null, why: 'HQ network degraded' });

function routingProbe(purpose: RoutePurpose): (host: string) => HostProbe {
  return purpose === 'pregate' && hqNetworkDegraded() ? degradedProbe : probeHost;
}

/** A saved disk reading younger than the limit. 0 = never: the disk is always measured. */
export function diskFactYoung(fact: Pick<HostFact, 'factsAt'> | undefined, maxAgeMin: number, nowMs: number): boolean {
  const ageMin = (nowMs - Date.parse(fact?.factsAt ?? '')) / 60_000; // not-policy: unit conversion
  return ageMin >= 0 && ageMin < maxAgeMin;
}

function pregateDiskAllowed(host: string, purpose: RoutePurpose, probe: (host: string) => HostProbe = probeHost, fact?: Pick<HostFact, 'diskFreeMb' | 'factsAt'>, nowMs = Date.now()): boolean {
  if (purpose !== 'pregate') return true;
  const policy = liveHostSpreadPolicy();
  let diskFreeMb = fact?.diskFreeMb;
  if (!(validDiskFreeMb(diskFreeMb) && diskFactYoung(fact, policy.diskFactMaxAgeMin, nowMs))) try {
    const p = probe(host);
    if (p.reachable && validDiskFreeMb(p.diskFreeMb)) diskFreeMb = p.diskFreeMb;
  } catch { /* keep the previous measurement */ }
  return validDiskFreeMb(diskFreeMb) && diskFreeMb >= policy.minDiskFreeMb;
}

/** Policy and defaults cannot attest that a host is still active during a ledger outage. */
export function hasRetirementInfo(facts: ResourceFacts): boolean {
  return facts.registryRead !== false && facts.retiredHosts !== undefined;
}

export function filterRoutable(hosts: readonly string[], purpose: RoutePurpose, facts: ResourceFacts = resourceFacts(), probe = routingProbe(purpose)): string[] {
  if (!hasRetirementInfo(facts)) return [];
  const retired = new Set((facts.retiredHosts ?? []).map(f => f.host.slice(f.host.lastIndexOf('@') + 1).toLowerCase()));
  return hosts.filter(h => {
    if (retired.has(h.slice(h.lastIndexOf('@') + 1).toLowerCase())) return false;
    const e = hostAllowed(h, purpose, facts);
    return (e === null || e.ok) && pregateDiskAllowed(h, purpose, probe, e?.fact);
  });
}

/** Paid VMs the facts know (approved or not) with the role the purpose needs — for callers that *propose* a cloud start. */
export function paidHostsFor(purpose: RoutePurpose, facts: ResourceFacts = resourceFacts()): string[] {
  return facts.hosts.filter(f => f.paid && f.health !== 'unhealthy' && f.health !== 'reserved' && (servesPurpose(f.roles, purpose) || f.roles.includes('burst'))).map(f => f.host);
}

/** Every non-paid host the facts know (any role) — inventories / dashboards. */
export function localHosts(facts: ResourceFacts = resourceFacts()): string[] {
  return facts.hosts.filter(f => !f.paid).map(f => f.host);
}

/** The HQ host(s) — heavy work never runs there. */
export function hqHosts(facts: ResourceFacts = resourceFacts()): string[] {
  return facts.hosts.filter(f => f.hq).map(f => f.host);
}
