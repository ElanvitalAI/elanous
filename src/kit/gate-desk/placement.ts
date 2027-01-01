import { idlePlacementPenalty } from '../res-organs/idle-capacity.js';
import { bodyCost } from '../../resource-ledger/body-cost.js';
import { resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
// One read-only guardian snapshot per dispatch pass. Callers supply job-specific
// constraints (capabilities, exclusions, credentials) and candidate hosts.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { hostSlots, parseLandChecksPolicy, memFloorGb, reserveKindOf } from '../../land-graph/land-checks-remote.js';
import { busyWhy, capacityPolicyPath, parseCapacityPolicy } from '../resource-facts/capacity.js';
import { capabilityView } from '../host-readiness/capability.js';
import { resourceFacts } from '../resource-facts/facts.js';
import { readSpotOnboardFailures } from '../res-organs/world-rows-live.js';
import { eligibility, newWorkHold, onboardStateRoot, PURPOSE_ROLE, type RoutePurpose } from '../resource-facts/route.js';
import { placementValue, valuePolicy } from '../resource-facts/supply-value.js';
import { barredGateHostSet, landingGateHostSet } from '../resource-facts/check-pool.js';
import { hostCostClass } from '../resource-facts/cost-class.js';
import { ledgerInflight, liveHostSlots, type Inflight } from '../stage-slots/live.js';
import type { PlacementProfile } from '../host-readiness/contract.js';
import { liveReadinessGate, readinessBlocks, readinessCurrent, withDiskLine } from '../host-readiness/index.js';
import { loadHostClaimsPolicy } from '../resource-facts/host-claims.js';
import { liveHostSpreadPolicy, readRecentDispatchCounts, recordHostDispatch } from '../resource-facts/host-spread.js';
import { workerMarket } from '../resource-facts/spot-fact.js';
import { loadTscRadiusPolicy } from '../tsc-radius/live.js';
import { effectiveReserveGb } from '../tsc-radius/slot-ledger.js';
import type { HostFact } from '../resource-facts/types.js';
import { opsNumber, withOpsValuesText } from '../ops-values/reader.js';
import { fileDeskStore, judgeKind } from './index.js';
import { deskRoot } from './paths.js';
// Most placement reads do not need the failure inbox and its graph-runner dependencies.
const failureInbox = () => require('../failure-inbox/index.js') as typeof import('../failure-inbox/index.js');
import { canaryProbeHeld } from '../../worker/canary-probe-hold.js';

export type Candidate = { bodies?: readonly RunningBody[]; /** the asked body may start a type check on the host · absent = as its kind does */ checksTypes?: boolean; proof?: boolean; idleSpot?: boolean; tried?: boolean; host: string; tags?: readonly string[]; free?: number; spent?: number; inflight?: number; route?: RoutePurpose };
const actions = {
  'cheap-check': 'cheap-check', pregate: 'gate-pregate', 'full-gate': 'rail', tsc: 'test-shard', review: 'review',
  'hand-placement': 'hand-tab', 'ta-launch': 'fleet-goal',
} as const;
type Action = typeof actions[keyof typeof actions] | 'mission' | 'release-prepare';
// evidence: the readiness-canary cohort (READINESS-NEW-CHECK-CANARY) for injected worlds · absent = the live registry.
type Inputs = { facts: readonly HostFact[]; slots: ReturnType<typeof parseLandChecksPolicy>['slots'] | null; evidence?: readonly HostFact[] };
/** `why` = the admission check that refused the host · `detail` = the measurement behind it · `all` = every refusal, when the reader asked. */
export type PlacementRoom = { cap: number; left: number; slots: number; why?: string; detail?: string; all?: readonly string[] };
export type PlacementBody = 'subagent' | 'child-harness' | 'codex-mission' | 'ta-pod';
type Request = {
  body?: PlacementBody;
  rooms?: Record<string, PlacementRoom>;
  /** Filled with why each candidate was refused. Unlike `rooms` it changes no decision. */
  refused?: Record<string, string>;
  /** The caller will record the host actually acquired, rather than this ranking's first host. */
  deferSelectionRecord?: boolean;
  /** filled with how many starts each accepted host can take now (its free slots and RAM) · changes no answer */
  starts?: Record<string, number>;
  /** Observers only: name every refusal of a host, not just the first. The answer itself does not change. */
  explain?: boolean;
  action?: Action;
  key?: string;
  skipped?: Record<string, string>;
  /** Per-call evidence, independent of the best-effort placement event. */
  evidence?: { skipped?: Record<string, string>; unavailable?: string };
  expressHost?: string;
  /** Main verification: landing and installs wait for it, so it is seated before other work. Every fixed gate counts, and an
   *  overloaded gate is the last choice instead of a refusal. Role, readiness, holds, disk and RAM still refuse. */
  first?: boolean;
  kind: string;
  purpose: RoutePurpose;
  candidates: Candidate[];
  worldGates?: boolean;
  need?: number;
  allows?: (tags?: readonly string[]) => boolean;
  requiredTools?: readonly string[];
};
type Score = { value?: number; fresh?: number; costClass: number; idleSpot?: boolean; tried?: boolean; assigned: number; host: string; score: number; free: number; ageMs: number; load: number; memAvailGb: number; busy?: boolean };

/** CPU baseline (⌊cpus ÷ cores⌋); on a spot with a RAM measure, the larger RAM room (⌊GiB ÷ gibPerBatch⌋, never above cpus) —
 *  SPOT-HAND-FLEET-BODY · bounded by max · at least 1 · unmeasured = 1. */
export function fleetBatchCap(cpus: number | null, max: number, cores: number, spotGib?: number | null, gibPerBatch?: number): number {
  if (!(cpus && cpus > 0)) return 1;
  let units = cpus / cores;
  if (spotGib != null && Number.isFinite(spotGib) && gibPerBatch && gibPerBatch > 0) units = Math.max(units, Math.min(cpus, spotGib / gibPerBatch));
  return Number.isFinite(units) ? Math.min(max, Math.max(1, Math.floor(units))) : 1;
}

let slotPolicy: ReturnType<typeof loadTscRadiusPolicy>['slots'] | undefined;
/** Free RAM the host's type-check queue needs before it starts one check of a body: its own reserve and its own size for that check.
 *  Bodies do not pay for it. Packed down to the busy floor (12 GiB) they left less than the queue asks for (16 + 5), so their
 *  checks waited 600 s each and ended «no-free-slot» (12-22 minih: one gate queued for 44 min). */
export function typecheckKeepGb(f: Pick<HostFact, 'spotProfile'>): number {
  const slots = slotPolicy ??= loadTscRadiusPolicy().slots;
  return effectiveReserveGb({ totalGb: f.spotProfile?.ramGiB ?? Infinity, availableGb: 0 }, slots) + Math.max(slots.gbTsgo.affected, slots.gbTsgo['pwa-env']);
}
/** Whether a body may start a type check on its host. A subagent on a spot runs none: the conductor's launch tells it so by this same
 *  answer, and the check host reads its types. Kept anyway, that room (24 of the 28 GiB free on an 8-core spot) held such a host at two
 *  bodies. A relay mission weighs what a subagent does but checks types itself, so its caller says so. */
export const checksTypesThere = (body: PlacementBody | 'tsc' | undefined, preemptible: boolean | null | undefined): boolean => !(body === 'subagent' && preemptible);
export const bodyChecksTypes = (r: RunningBody, preemptible: boolean | null | undefined): boolean =>
  typeof r === 'string' ? checksTypesThere(r, preemptible) : (r.checksTypes ?? checksTypesThere(r.body, preemptible));
const keepGb = (f: Pick<HostFact, 'spotProfile'>, checksTypes: boolean): number => checksTypes ? typecheckKeepGb(f) : 0;

/** One running body (each goal of a batch has its own). `at` = when it was placed · absent = treated as just placed. */
export type RunningBody = PlacementBody | { readonly body: PlacementBody; readonly at?: string; readonly checksTypes?: boolean };
type BodyCosts = Pick<PlacementProfile, 'body_gib'>;
type FleetCosts = PlacementProfile & { body_cores_by_kind?: Partial<Record<PlacementBody, number>> };
/** No host OS/backend fact is available here. Aggregate represented backends conservatively, and retain
 * the existing policy for each body with insufficient evidence. One snapshot is shared by the pass. */
export function fleetMeasuredCosts(p: PlacementProfile, now: number, stateRoot: string): FleetCosts {
  const kinds = { subagent: ['subagent'], 'child-harness': ['child-harness'], 'codex-mission': ['codex', 'claude', 'agy'], 'ta-pod': ['ta'] } as const;
  const gib = { ...p.body_gib }, cores: Partial<Record<PlacementBody, number>> = {};
  try {
    for (const [body, names] of Object.entries(kinds) as [PlacementBody, readonly string[]][]) {
      const results = names.map(name => bodyCost(name, body === 'codex-mission' ? 'mission' : 'work', undefined, { now, path: resourceLedgerPath(stateRoot) }));
      const measured = results.filter(r => r.source === 'measured');
      if (!measured.length && !results.some(r => r.lastFailure)) continue;
      // A mission can run an unobserved backend, so its existing reservation remains a floor.
      const fallback = body === 'codex-mission' || measured.length < results.length;
      gib[body] = Math.max(...results.filter(r => r.source === 'measured' || r.lastFailure).map(r => r.gib), ...(fallback ? [p.body_gib?.[body] ?? 0] : []));
      cores[body] = Math.max(...measured.map(r => r.cores), ...(fallback ? [p.body_cores ?? 0] : []));
    }
  } catch { return p; } // An unreadable ledger must not replace host-policy admission with an invented zero.
  return Object.keys(cores).length ? { ...p, body_gib: gib, body_cores_by_kind: cores } : p;
}
/** The one rule for running work: what was placed within one fact window of the measurement is still charged, the rest is already in it.
 *  An unknown time is charged. */
export const unsettled = <T extends { readonly at?: string }>(work: readonly T[], loadAt: string | null | undefined, windowMs: number): T[] =>
  work.filter(w => !(Date.parse(w.at ?? '') <= Date.parse(loadAt ?? '') - windowMs));
/** What the running bodies still owe the measurement. The measured free RAM and load already hold a settled body; charging it again
 *  closed hosts with room. Only a body placed within one fact window of the measurement is charged. */
export function unmeasuredBodies(p: BodyCosts, running: readonly RunningBody[], loadAt: string | null | undefined, windowMs: number): { count: number; gib: number; cores?: number } {
  const gib = p.body_gib ?? {}, heaviest = Math.max(0, ...Object.values(gib));
  const cores = (p as FleetCosts).body_cores_by_kind, base = (p as FleetCosts).body_cores ?? 0;
  const heaviestCores = Math.max(base, ...Object.values(cores ?? {}));
  const fresh = unsettled(running.map(r => typeof r === 'string' ? { body: r } : r), loadAt, windowMs);
  return { count: fresh.length, gib: fresh.reduce((sum, r) => sum + (gib[r.body] ?? heaviest), 0),
    ...(cores && { cores: fresh.reduce((sum, r) => sum + (cores[r.body] ?? (gib[r.body] ? base : heaviestCores)), 0) }) };
}

/** How many fleet batches one host runs at once. Admission and the fleet stage cap both read this one function: two formulas gave a
 *  16-core host 8 batches here and 2 in the stage cap, and the fleet stopped at 13 with room left (12-22 13:27).
 *  With a body the limit is that body's measured RAM, above what one type check needs, and its cores. A plain count made a subagent
 *  as heavy as a mission (12-22); `batches_max` remains for work whose cost nobody measured. */
export function hostBatchLimit(p: Pick<PlacementProfile, 'batches_max' | 'cores_per_batch' | 'spot_gib_per_batch' | 'body_gib' | 'body_cores'>,
  f: Pick<HostFact, 'ncpu' | 'memAvailGb' | 'preemptible' | 'spotProfile'> & Partial<Pick<HostFact, 'load1'>>, floorGb: number, body: PlacementBody | 'tsc' | undefined, inflight: number, owed?: { count: number; gib: number; cores?: number }, checksTypes = checksTypesThere(body, f.preemptible)): number {
  const gib = body && p.body_gib?.[body];
  const bodyCores = (body && body !== 'tsc' ? (p as FleetCosts).body_cores_by_kind?.[body] : undefined) ?? p.body_cores;
  if (!gib) return fleetBatchCap(f.ncpu, p.batches_max!, p.cores_per_batch!, f.preemptible ? f.spotProfile?.ramGiB ?? f.memAvailGb : null, p.spot_gib_per_batch);
  if (!f.ncpu || f.memAvailGb == null) return Math.max(1, inflight);
  // CHECK-ROOM-NOT-TWICE: the room kept for a type check is for one a body starts beside its work. A check is that type check: kept once more, a
  // 62 GiB spot with 16 cores ran one check at a time while 102 waited (12-24 05:27). It leaves the floor of its host free, as before.
  const byRam = Math.floor(Math.max(0, f.memAvailGb - Math.max(floorGb, body === 'tsc' ? 0 : keepGb(f, checksTypes)) - (owed?.gib ?? inflight * gib)) / gib);
  if (!bodyCores) return Math.min(p.batches_max!, f.ncpu, inflight + byRam);
  const byCpu = Math.floor(Math.max(0, f.ncpu - (f.load1 ?? 0) - (owed?.cores ?? (owed?.count ?? inflight) * bodyCores)) / bodyCores);
  return inflight + Math.min(byRam, byCpu);   // no count on top: a settled body's cost is in the load and the RAM
}

/** Cores of the work placed on a host that its load reading does not show yet: checks from the desk and missions from the fleet.
 *  Each lane counted only its own, so several filled the same idle machine within one reading (12-23 08:42: minih at 618 % with five
 *  missions and the main verification together). A reading shows a start after `load_lag_sec`; from then on nothing is charged twice. */
type DeskJobs = ReturnType<ReturnType<typeof fileDeskStore>['open']>;
/** The desk's open jobs for the readers of one process: half a second to read, and a pass makes a new reader after each start (12-23 21:40).
 *  A list up to `keepMs` old decides as well: a check placed since then is in the next one. */
export function deskJobsKept(stateRoot: string, keepMs: number, clock = Date.now, read = (): DeskJobs => fileDeskStore(deskRoot(stateRoot), clock).open()): () => DeskJobs {
  let kept: { at: number; jobs: DeskJobs } | undefined;
  return () => (kept && clock() - kept.at < keepMs ? kept : kept = { at: clock(), jobs: read() }).jobs;
}
export function unseenCores(now: number, stateRoot: string, bodyCores: number, open = (): DeskJobs => fileDeskStore(deskRoot(stateRoot), () => now).open()): (f: Pick<HostFact, 'host' | 'loadAt'>) => { checks: number; missions: number } {
  const lag = loadHostClaimsPolicy().loadLagSec * 1000;   // not-policy: unit conversion
  const cores = liveHostSpreadPolicy().jobCpuWeight;
  let checks: DeskJobs = [], fleet: Inflight | undefined;
  try { checks = open().filter(j => j.status === 'running' && j.host); } catch { /* no desk here */ }
  // The fleet's ledger is 60 MB, and a fleet question names its bodies itself: read only when somebody asks for the missions.
  const missionsOf = (host: string) => { if (!fleet) try { fleet = ledgerInflight(stateRoot); } catch { fleet = new Map(); /* no fleet here */ } return fleet.get(host) ?? []; };
  return f => {
    const started = checks.filter(j => sameHost(j.host!, f.host)).map(j => ({ at: j.startedAt }));
    return { checks: unsettled(started, f.loadAt, lag).length * cores,
      get missions() {
        const bodies = missionsOf(f.host);
        return typeof bodies === 'number' ? 0 : unsettled(bodies.map(b => typeof b === 'string' ? {} : b), f.loadAt, lag).length * bodyCores;
      } };
  };
}
const sameHost = (a: string, b: string) => a.slice(a.lastIndexOf('@') + 1).toLowerCase() === b.toLowerCase();

/** A server kept for the landing checks. It is well: `not-ready` sent people to look for a fault there. */
const MOVED = 'moved to cheap-check pool';
export function routeSkipReason(why: string) {
  return why.startsWith('no tag ') || why.startsWith('no role ') ? 'tag-mismatch'
    : why === MOVED ? MOVED : why.startsWith('short of room') ? 'short of room' : 'not-ready';
}

export function placementPolicy() {
  const text = withOpsValuesText('land-checks-remote.yaml', readFileSync(capacityPolicyPath(), 'utf8'));
  const policy = parseCapacityPolicy(text);
  return { text, policy, slots: parseLandChecksPolicy(text).slots };
}

function snapshot(now: number, root: string, inputs?: Inputs) {
  const facts = resourceFacts({ now: new Date(now), fresh: true });
  const gate = liveReadinessGate(now, inputs?.evidence);
  const placement = gate.contract?.placement;
  if (!placement || !gate.policy) throw new Error('Missing placement policy');
  const { text, policy, slots: landSlots } = placementPolicy();
  const weights = parse(text).placement;
  const weight = (v: number) => {
    if (!Number.isFinite(v)) throw new Error('Invalid placement weight');
    return Math.min(1, Math.max(0, v));
  };
  const slots = inputs?.slots ?? landSlots;
  if (!slots) throw new Error('Missing slot policy');
  return { value: valuePolicy(root), facts, hosts: inputs?.facts ?? facts.hosts, gate, placement, diskGb: (f: HostFact) => withDiskLine(gate.policy!, f).minFreeGb, policy, slots, ...liveHostSlots(now),
    load: weight(weights.load), memory: weight(weights.memory), room: weight(weights.slots) };
}

export function gatePlacement(now = Date.now(), store?: { event(row: Record<string, unknown>): void },
  stateRoot = effectiveInstanceRoot(), inputs?: Inputs, jobs?: () => DeskJobs, /** performance.now() at the moment `now` was read */ started = performance.now(), holdNow: () => number = () => now) {
  let view: ReturnType<typeof snapshot> | null | undefined;
  // The pass clock can precede the ledger read by minutes. Advance it by elapsed
  // monotonic time, while preserving injected clocks used by synthetic worlds.
  let factsReadAt = now;
  let unseen: ReturnType<typeof unseenCores> | undefined, seenJobs: DeskJobs | undefined;
  // ROOM-ASKED-ONCE (12-23 12:38Z: 52 s of a pass of 174 s went to the room question; each one read the whole failure inbox and the last 4000
  // acts again, 40 ms or more). One caller of this function decides over one snapshot, so both are read once for it.
  let onboard: ReturnType<typeof readSpotOnboardFailures> | undefined;
  let fleetCosts: FleetCosts | undefined;
  let canaryLimit: number | undefined;
  const readOnce = { stateRoot, get onboardFailures() { return onboard ??= readSpotOnboardFailures(onboardStateRoot(stateRoot)); } };
  const clearedBindings = new Set<string>();
  return ({ kind, key, purpose, action = (actions as Partial<Record<RoutePurpose, Action>>)[purpose], candidates, worldGates, allows, requiredTools, need = 1, body, rooms, starts, skipped: excluded, evidence, expressHost, first, explain, refused, deferSelectionRecord }: Request): string[] => {
    if (rooms) for (const host of Object.keys(rooms)) delete rooms[host];
    const top: Score[] = [];
    const bundleMisses = new Map<string, { action: string; bundle: string; owner_cell: string; reason: string }>();
    const bindingHosts = new Map<string, Set<string>>();
    const skipped: Record<string, string> = { ...excluded };
    const details: Record<string, string> = {};
    const all: Record<string, string[]> = {};
    if (view === undefined) {
      try {
        view = snapshot(now, stateRoot, inputs);
        factsReadAt = now + (performance.now() - started);
      } catch (error) {
        console.warn('Gate placement snapshot unavailable', error);
        view = null;
      }
    }
    const profile = action && view?.placement.actions[action];
    const recent = action === 'test-shard' ? readRecentDispatchCounts({ stateRoot, nowMs: now, purpose: action }) : {};
    if (view && (!action || profile)) {
      const { facts, slots, policy, capOf, activeOf, gate: readiness } = view;
      // ROOM-FACTS-ONCE: one caller keeps one snapshot for its whole pass. What other programs start meanwhile is in the desk's list, so a newer
      // list is counted anew; the fleet's own new bodies come with the question (`bodies`).
      let open: DeskJobs | undefined;
      try { open = jobs?.(); } catch { /* counted as before */ }
      if (!unseen || (open && open !== seenJobs)) { unseen = unseenCores(now, stateRoot, view.placement.actions['fleet-goal']?.body_cores ?? 0, open ? () => open! : jobs); seenJobs = open; }
      if (worldGates) {
        candidates = [];
        for (const f of facts.hosts) {
          if (f.source !== 'ledger' || !f.roles.includes('gate')) continue;
          const row = readinessCurrent(f);
          if (row?.verdict !== 'ready' || !row.passed) { skipped[f.host] = 'not-ready'; continue; }
          candidates.push({ host: f.host });
        }
      }
      // Direct heavy checks receive an already routed list from hostsFor.
      if (!excluded && (purpose === 'full-gate' || purpose === 'tsc')) {
        const offered = new Set(candidates.map(c => c.host));
        for (const f of facts.hosts) {
          if (offered.has(f.host) || !f.roles.includes(PURPOSE_ROLE[purpose])) continue;
          const route = eligibility(f, purpose, undefined, readiness, undefined, readOnce);
          if (!route.ok) skipped[f.host] = routeSkipReason(route.why);
        }
      }
      const baseWeight = action === 'mission' ? view.placement.actions['fleet-goal'] : profile;
      const weight = baseWeight && (action === 'fleet-goal' || action === 'mission')
        ? fleetCosts ??= fleetMeasuredCosts(baseWeight, now, stateRoot) : baseWeight;
      // Every body keeps a work folder. Those placed after the measurement are not in the free space yet.
      // An unknown free space takes nothing: a full disk stops everything on the host.
      const folder = body && weight?.body_disk_gib?.[body];
      const owedOf = (f: HostFact, c?: Request['candidates'][number]) => c?.bodies && unmeasuredBodies(weight ?? {}, c.bodies, f.loadAt, policy.maxFactAgeMin * 60_000);
      const byDiskOf = (f: HostFact, c?: Request['candidates'][number]): number => folder
        ? Math.floor(((f.diskFreeMb ?? 0) / 1024 - view!.diskGb(f)) / folder) - (owedOf(f, c)?.count ?? c?.inflight ?? 0) : Infinity;
      // hostBatchLimit charges the bodies a fleet question names (`bodies`, or the bare count), so there only the checks are added.
      const fleetAsk = action === 'fleet-goal' || action === 'mission';
      const addedOf = (f: HostFact, c?: Request['candidates'][number]): number => {
        const work = unseen!(f);
        return work.checks + (fleetAsk && (c?.bodies || c?.inflight) ? 0 : work.missions);
      };
      const loaded = (f: HostFact, added: number): HostFact => added && typeof f.load1 === 'number' ? { ...f, load1: f.load1 + added } : f;
      // Select from the entire world, so successive batches cannot each pick a different fixed fallback.
      const pad = purpose === 'cheap-check' || purpose === 'ta-launch' || purpose === 'review' || purpose === 'hand-placement';
      // The fixed pads and the fixed gates, each up to the policy's count. A judge body lent by the hand lane counts as a pad (JUDGE-USES-HAND-PAD).
      const fixedOf = (pad: boolean, lane: RoutePurpose, fits: (f: HostFact) => boolean = () => true) => view!.hosts.filter(f => !f.hq && f.paidApproved && f.health === 'healthy'
        && workerMarket(f) === 'fixed' && f.roles.includes(view!.placement.fixed_fallback[pad ? 'pad' : 'gate']) && !newWorkHold(f.host, facts)
        && eligibility(f, lane, undefined, readiness, holdNow(), readOnce).ok && fits(f))
        .sort((a, b) => {
          const ready = (f: HostFact) => !profile?.bundle || capabilityView(f, now, readiness.contract).bundles.includes(profile.bundle);
          // An overloaded machine refuses the work anyway: as the one fallback it kept an idle peer out (12-22 aws9 load 14.7/8 · 828a 0.5/16).
          // So does one whose disk has no room for this work.
          // No batch limit is applied here, so a fleet question's own missions are added too (`addedOf` without the candidate).
          const busy = (f: HostFact) => busyWhy(loaded(f, addedOf(f)), view!.policy) !== null || (profile && f.diskFreeMb != null && f.diskFreeMb / 1024 < view!.diskGb(f))
            || byDiskOf(f, candidates.find(c => c.host === f.host)) <= 0;
          return Number(busy(a)) - Number(busy(b)) || Number(ready(b)) - Number(ready(a)) || a.priority - b.priority || a.host.localeCompare(b.host);
        }).slice(0, (pad ? view!.placement.fixed_pads_max : view!.placement.fixed_gates_max) ?? 1);
      const hasTools = (f: HostFact) => !requiredTools?.length || requiredTools.every(t => f.readiness?.toolchain?.tools?.[t] === true);
      const movedCheckHosts = (purpose === 'pregate' || purpose === 'cheap-check') ? (purpose === 'pregate' ? barredGateHostSet : landingGateHostSet)(view.hosts, { stateRoot }) : new Set<string>();
      const fallbacks = fixedOf(pad, purpose === 'cheap-check' ? purpose : pad ? 'ta-launch' : 'pregate',
        f => hasTools(f) && !(purpose === 'pregate' && movedCheckHosts.has(f.host.toLowerCase()))); // a gate kept for landing checks is no fallback for the others
      const lentPads = judgeKind(kind) && candidates.some(c => c.route === 'hand-placement')
        ? fixedOf(true, 'hand-placement', f => !fallbacks.some(p => p.host === f.host) && !f.tags?.includes('role:mission-pad') && (!allows || allows(f.tags))) : fallbacks;
      for (const c of candidates) {
        const host = c.host;
        const measured = view.hosts.find(h => h.host === host);
        const added = measured ? addedOf(measured, c) : 0;
        // The main check (`first`) keeps little on disk: a host that is only asked to take less work still takes it. A host told to stop does not.
        const spared = first && measured?.roomHold?.stage === 'less' ? { ...measured, roomHold: undefined } : measured;
        const f = spared && loaded(spared, added);
        if (!f || f.hq) { skipped[host] = 'not-ready'; continue; }
        // The first refusal decides. An observer (`explain`) hears every one: fixing the first alone opens nothing when three hold.
        const refusals: string[] = [];
        const refuse = (why: string, detail = why): boolean => {
          if (!refusals.length) { skipped[host] = why; if (detail !== why) details[host] = detail; }
          refusals.push(detail);
          return !explain;
        };
        // Re-read the canary hold for each decision at the requested placement time.
        if (canaryProbeHeld(stateRoot, host, holdNow() ?? now) && refuse('canary probe hold')) continue;
        // Recheck the world inside the dispatch pass, including the ordinary test-run lane.
        const borrowed = f.tags?.includes('role:judge-body');
        if (borrowed && (!judgeKind(kind) || f.tags?.includes('role:judge-park') ||
            workerMarket(f) !== 'fixed' || !capabilityView(f, now).bundles.includes('B-REVIEW'))) {
          if (refuse('judge body reserved or draining')) continue;
        }
        if (judgeKind(kind) && f.tags?.includes('role:mission-pad')) { refuse('mission pad'); all[host] = refusals; continue; }
        // Desk judge bodies borrow a pregate/hand slot for test-run. Keep that route's
        // safety checks and require the review bundle only for the borrowed body.
        const parityAction = purpose === 'test-run' && c.route ? 'review' : action;
        const binding = parityAction && view.placement.actions[parityAction];
        const isMovedCheckHost = movedCheckHosts.has(host.toLowerCase());
        if (purpose === 'pregate' && isMovedCheckHost && refuse(MOVED)) continue;
        if (!first && !borrowed && !(purpose === 'cheap-check' && isMovedCheckHost) && action !== 'release-prepare' && purpose !== 'burst' && workerMarket(f) === 'fixed'
          && !(c.route === 'hand-placement' ? lentPads : fallbacks).some(p => p.host === host)) {
          if (refuse('outside fixed fallback')) continue;
        }
        if (allows && !allows(f.tags)) { refuse('tag-mismatch'); all[host] = refusals; continue; }
        if (requiredTools?.length) {
          const missingTools = requiredTools.filter(t => f.readiness?.toolchain?.tools?.[t] !== true);
          if (missingTools.length && refuse(`missing tool: ${missingTools.join(',')}`)) continue;
        }
        const reserved = newWorkHold(host, facts);
        if (reserved && refuse('not-ready', reserved)) continue;
        const route = c.route ?? purpose;
        // The conductor's single proof capsule may demonstrate the hand role. All other checks still apply.
        const proof = action === 'fleet-goal' && route === 'ta-launch' && c.proof && f.preemptible;
        const movedToCheap = route === 'cheap-check' && isMovedCheckHost && !f.roles.includes(PURPOSE_ROLE[route]);
        const admitted = eligibility(proof || movedToCheap ? { ...f, roles: [...f.roles, PURPOSE_ROLE[route]] } : f, route, undefined, readiness, holdNow(), readOnce);
        if (!admitted.ok && refuse(routeSkipReason(admitted.why), admitted.why)) continue;
        // A hand doing a relayed review never consumes the native reviewer's GitHub/Codex login.
        const runtime = action === 'review' && workerMarket(f) === 'spot'
          ? 'relay' : profile?.runtime;
        if (runtime && runtime !== route) {
          const why = readinessBlocks(f, runtime, view.gate.policy, view.gate.done, view.gate.contract, now);
          if (why && refuse(why)) continue;
        }
        const bundled = (as?: string) => capabilityView(f, now, readiness.contract, as).bundles.includes(profile!.bundle!);
        if (rooms && profile?.bundle && !bundled(body)) {
          if (refuse(`${profile.bundle} unavailable`)) continue;
        }
        const ageMs = factsReadAt - Date.parse(f.loadAt ?? '');
        // LOCAL-FIRST-PLACEMENT: a gate-role host keeps gate_reserve_cores free for gates (the ledger value) instead of going last
        // A spot rented to implement keeps none: with 8 cores and 8 reserved, any load at all kept the fleet out of it (12-23 10:35).
        // Nor does the one that is to prove its image: it is still a check machine then, and checks kept its one goal out three times (12-23 20:06).
        const gateReserve = action === 'fleet-goal' && !proof && f.roles.includes(PURPOSE_ROLE.pregate) && !(f.preemptible && f.roles.includes(PURPOSE_ROLE['ta-launch'])) ? profile?.gate_reserve_cores ?? 0 : 0;
        if (gateReserve > 0 && f.ncpu != null && f.load1 != null && f.ncpu - f.load1 < gateReserve) { if (refuse('gate cores reserved')) continue; }
        if (!(ageMs <= policy.maxFactAgeMin * 60_000)) { refuse('stale or missing facts'); all[host] = refusals; continue; }
        if (![f.ncpu, f.load1, f.memAvailGb].every(n => typeof n === 'number' && Number.isFinite(n)) || !f.ncpu || f.ncpu < 0 || f.load1 == null || f.load1 < 0 || f.memAvailGb == null) { refuse('incomplete facts'); all[host] = refusals; continue; }
        // REVIEW-ROOM-BY-CAP: a review body waits for a model. The CPU load of other work and the slots it holds do not refuse it.
        const waitsOnModel = kind === 'review-body';
        const busy = busyWhy(waitsOnModel ? { ...f, load1: 0 } : f, policy);
        if (busy && (!first || busy.includes('RAM')) && refuse(busy.includes('RAM') ? 'below RAM floor' : 'overloaded', added && !busy.includes('RAM') ? `${busy} (${added} cores just placed)` : busy)) continue;
        const load = f.load1 / f.ncpu;
        if (profile && f.diskFreeMb != null && f.diskFreeMb / 1024 < view.diskGb(f) && refuse('below disk floor')) continue;
        const check = profile?.mem_gb === 'shard' && (kind === 'isolation' || kind === 'ratchet' || kind === 'gates') ? kind : 'tsc';
        const floor = profile?.mem_gb === 'capacity' || purpose === 'test-run' ? policy.minMemAvailGb ?? 0
          : memFloorGb(check, hostSlots(slots, f), reserveKindOf(f));
        if (f.memAvailGb < floor && !refusals.some(r => r.includes('RAM')) && refuse('below RAM floor')) continue;
        const ramSlots = Math.floor((f.memAvailGb - floor) / (slots.memGb[check] ?? slots.memGb.tsc)) + 1;
        // Desk room already debits earlier launches in the pass. The snapshot has not seen them yet.
        const room = Math.min(waitsOnModel ? Infinity : (capOf(host) ?? f.ncpu) - activeOf(host), ramSlots) - (c.spent ?? 0);
        const gib = body && weight?.body_gib?.[body];
        if (body && !(typeof gib === 'number' && gib > 0)) { refuse('body policy unavailable'); all[host] = refusals; continue; }
        // Occupancy is charged by recorded body; old rows use the heaviest policy allowance.
        const owed = owedOf(f, c), checksTypes = c.checksTypes ?? checksTypesThere(body, f.preemptible);
        const keepsTypecheck = checksTypes || !!c.bodies?.some(r => bodyChecksTypes(r, f.preemptible));
        const batchCap = (action === 'fleet-goal' || action === 'mission') && weight?.batches_max && weight.cores_per_batch
          ? hostBatchLimit(weight, f, floor, body, c.inflight ?? 0, owed, keepsTypecheck)
          : room;
        const byDisk = byDiskOf(f, c);
        if (byDisk <= 0 && refuse('below disk floor', `${f.diskFreeMb == null ? 'unknown' : Math.floor(f.diskFreeMb / 1024)} GiB disk free (${view.diskGb(f)} kept) holds no further ${body} of ${folder} GiB`)) continue;
        const left = Math.max(0, Math.min(batchCap - (c.inflight ?? 0), byDisk));
        if ((action === 'fleet-goal' || action === 'mission') && left <= 0
          && refuse('batch cap', gib && !(byDisk <= 0) ? `no room for one more ${body}: ${f.memAvailGb} GiB free (${Math.max(floor, keepGb(f, keepsTypecheck))} kept${keepsTypecheck ? ' for a type check' : ''}, ${gib} each) · ${(f.ncpu - f.load1).toFixed(1)} cores free (${(body && (weight as FleetCosts | undefined)?.body_cores_by_kind?.[body]) ?? weight?.body_cores ?? 0} each)` : undefined)) continue;
        if (refusals.length) { all[host] = refusals; continue; }
        // The desk's own seats are sized by type checks. A subagent on a spot runs none, so its host's room for that body is the whole limit.
        const free = Math.min(c.free ?? Infinity, (action === 'fleet-goal' || action === 'mission') && !checksTypes ? left : room);
        const row = readinessCurrent(f);
        const valued = action === 'fleet-goal' || action === 'gate-pregate';
        const parsedFresh = Date.parse(row ? (row.at ?? '') : (f.loadAt ?? ''));
        const fresh = Number.isFinite(parsedFresh) ? (row ? Date.parse(row.at ?? '') : parsedFresh) : 0;
        // Every condition has its own name: one text for all of them hid for days that the fourth one hit good servers.
        // READY-WHILE-THE-PASS-RUNS: a server measured after the pass began (its rows are read later) counted as measured in the future and was
        // refused to every check of that pass, in about 60 passes of 11 hours. The moment the facts were read decides, as it does for their age.
        const off = !valued ? null
          : f.health !== 'healthy' ? `health ${f.health}`
          : f.registryHealth && f.registryHealth !== 'ready' ? `registry says ${f.registryHealth}`
          : row && row.verdict !== 'ready' ? 'readiness check failed'
          : row && row.passed !== undefined && !row.passed?.includes('base') ? 'base check missing'
          : row && !(parsedFresh <= factsReadAt) ? 'readiness time lies ahead'
          : readinessBlocks(f, route, view.gate.policy, view.gate.done, view.gate.contract, now)
            || (!first && load >= view.value.high ? 'above the load target' : null);
        if (off) { skipped[host] = off; continue; }
        const value = valued ? placementValue(view.value, f, load, free, ramSlots, !!c.tried) : undefined;
        if (rooms) rooms[host] = { cap: batchCap, left, slots: Math.max(0, free) };
        if (free < need) { if (rooms) delete rooms[host]; skipped[host] = 'room-0'; continue; }
        const score = idlePlacementPenalty(stateRoot, host, now) + view.load * load + view.memory * floor / Math.max(1, f.memAvailGb) + view.room / free;
        if (binding?.bundle && (workerMarket(f) !== 'local' || parityAction === 'mission')) {
          if (workerMarket(f) !== 'local') {
            const cohort = bindingHosts.get(parityAction!) ?? new Set<string>();
            cohort.add(host);
            bindingHosts.set(parityAction!, cohort);
          }
          const row = capabilityView(f, now, readiness.contract, body).parity.find(r => r.action === parityAction);
          if (!row?.ready) {
            const gaps = row?.missing.map(path => path.join('+')).join(' or ');
            bundleMisses.set(host, { action: parityAction!, bundle: binding.bundle, owner_cell: binding.owner_cell!,
              reason: `${binding.bundle} missing ${gaps || 'evidence'} (${binding.owner_cell})` });
          }
        }
        if (starts) starts[host] = free;
        top.push({ value, fresh, costClass: hostCostClass(f), ...(action === 'fleet-goal' ? { idleSpot: !!c.idleSpot, tried: !!c.tried } : {}),
          assigned: Math.max(recent[host] ?? 0, c.spent ?? 0, c.inflight ?? 0, activeOf(host)), host, score, free, ageMs, load, memAvailGb: f.memAvailGb, ...(first && busy ? { busy: true } : {}) });
      }
      // Measure the binding against hosts that passed every ordinary routing/capacity guard.
      // Local hosts cannot dilute a non-local outage; exactly the policy limit still enforces.
      const informational = new Set<string>();
      for (const [boundAction, hosts] of bindingHosts) {
        const limit = canaryLimit ??= opsNumber('resource-readiness.yaml#canary.max_drop_percent', stateRoot);
        const dropped = [...hosts].filter(host => bundleMisses.get(host)?.action === boundAction).sort();
        if (dropped.length * 100 <= hosts.size * limit) {
          // Bookkeeping only: an unreadable inbox or a held lock must never stop a placement that used to succeed (review 50632).
          if (!clearedBindings.has(boundAction)) try { failureInbox().clearInformationalBinding(stateRoot, now, boundAction); clearedBindings.add(boundAction); }
          catch (error) { console.error(`BINDING_CLEAR_SKIPPED ${boundAction}: ${String((error as Error)?.message ?? error).slice(0, 160)}`); }
          continue;
        }
        informational.add(boundAction); clearedBindings.delete(boundAction);   // the alarm below opens it again
        const binding = view.placement.actions[boundAction]!;
        const alarm = { ev: 'bundle-binding-canary', action: boundAction, bundle: binding.bundle,
          to: ['GUARDIAN', binding.owner_cell], owner_cell: binding.owner_cell, mode: 'informational',
          before: hosts.size, after: hosts.size - dropped.length, max_drop_percent: limit, dropped,
          reasons: Object.fromEntries(dropped.map(host => [host, bundleMisses.get(host)!.reason])) };
        (store ?? fileDeskStore(deskRoot(stateRoot))).event(alarm);
        failureInbox().requestFleetHeal(stateRoot, now,
          `Bundle binding informational: ${boundAction}/${binding.bundle}; repair ${binding.owner_cell} and remeasure`, JSON.stringify(alarm));
      }
      for (let i = top.length - 1; i >= 0; i--) {
        const miss = bundleMisses.get(top[i]!.host);
        if (!miss || (informational.has(miss.action) && workerMarket(view.hosts.find(f => f.host === top[i]!.host)!) !== 'local')) continue;
        skipped[top[i]!.host] = miss.reason;
        top.splice(i, 1);
      }
      // Bound the lead relative to peers with room. A lone survivor can still work.
      // LOCAL-FIRST-PLACEMENT ⊕ SPOT-FIRST-FLEET-AND-GATE: every lane but release-prepare/burst fills local hosts, then spot, then the
      // one fixed fallback — the spread cap works inside one cost class.
      const rank = (h: Score) => first ? Number(!!h.busy) : action === 'release-prepare' || purpose === 'burst' ? 0 : h.costClass;
      const floors = new Map<number, number>();
      for (const h of top) floors.set(rank(h), Math.min(h.assigned, floors.get(rank(h)) ?? Infinity));
      const maxLead = view.placement.max_lead;
      const capped = (h: Score) => first ? 0 : Number(h.assigned >= floors.get(rank(h))! + maxLead);
      top.sort((a, b) => rank(a) - rank(b) || capped(a) - capped(b)
        || (action === 'fleet-goal' ? Number(b.idleSpot) - Number(a.idleSpot) : 0)
        || Number(b.host === expressHost) - Number(a.host === expressHost)
        || (a.value != null && b.value != null ? b.value - a.value || b.fresh! - a.fresh! : 0)
        || (action === 'fleet-goal' ? Number(a.tried) - Number(b.tried) || a.score - b.score : 0)
        || a.load - b.load || a.score - b.score);
    }
    const order = top.map(c => c.host);
    if (refused) for (const c of candidates) if (skipped[c.host] && !order.includes(c.host)) refused[c.host] = details[c.host] ?? skipped[c.host]!;
    if (rooms) for (const c of candidates) if (!rooms[c.host] && skipped[c.host]) rooms[c.host] = { cap: 0, left: 0, slots: 0, why: skipped[c.host], ...(details[c.host] && { detail: details[c.host] }), ...(all[c.host] && { all: all[c.host] }) };
    if (evidence) {
      evidence.skipped = Object.fromEntries(Object.entries(skipped).map(([host, reason]) =>
        [host, details[host] ? `${reason} (${details[host]})` : reason]));
      evidence.unavailable = !view ? 'placement snapshot unavailable' : action && !profile ? 'placement policy unavailable' : undefined;
    }
    const why = !view || (action && !profile) ? 'queued, placement policy unavailable'
      : expressHost && order[0] === expressHost ? 'express slot available'
      : order.length && action === 'fleet-goal' ? 'fleet capacity within share, local first, gate cores reserved'
      : order.length ? 'lowest load within share' : 'queued, no eligible capacity';
    if (order[0] && action === 'test-shard' && !rooms && !deferSelectionRecord && !recordHostDispatch(order[0], action, { stateRoot, nowMs: now })) {
      if (evidence) evidence.unavailable = 'host selection could not be recorded';
      return [];
    }
    const skipReasonCounts: Record<string, number> = {};
    for (const reason of Object.values(skipped)) skipReasonCounts[reason] = (skipReasonCounts[reason] ?? 0) + 1;
    try {
      const selected = order[0] && view?.hosts.find(f => f.host === order[0]);
      const bundle = profile?.bundle;
      const status = selected && bundle ? capabilityView(selected, now, view?.gate.contract).bundleStatus[bundle] : undefined;
      (store ?? fileDeskStore(deskRoot(stateRoot))).event({
        ev: 'placement', action, bundle, bundleReady: status?.enforced ? status.satisfied : null,
        localAvailable: top.some(h => h.costClass === 0), kind, key, chosen: order[0] ?? null, top: top.slice(0, 3), why, skipped, skipReasonCounts,
      });
    } catch (error) { console.warn('Gate placement event unavailable', error); }
    return order;
  };
}

/** The fleet's room question over one admission snapshot, for a caller that asks about many hosts at once. */
export function fleetRoomReader(now = Date.now(), stateRoot = effectiveInstanceRoot(), inputs?: Inputs, store?: { event(row: Record<string, unknown>): void }, explain = false, jobs?: () => DeskJobs) {
  // Keep an explicitly requested historical time anchored there, while a long-lived
  // reader advances its lease clock with elapsed wall time between decisions.
  const createdAt = Date.now();
  const place = gatePlacement(now, store, stateRoot, inputs, jobs, performance.now(), () => now + Date.now() - createdAt);
  return (host: string, inflight: number, body: PlacementBody = 'child-harness', bodies?: readonly RunningBody[], checksTypes?: boolean, proof?: boolean): PlacementRoom => {
    const rooms: Record<string, PlacementRoom> = {};
    place({ purpose: 'ta-launch', kind: 'fleet-batch',
      action: body === 'codex-mission' ? 'mission' : 'fleet-goal', body, rooms, explain, candidates: [{ host, inflight, bodies, ...(checksTypes === undefined ? {} : { checksTypes }), ...(proof ? { proof } : {}) }] });
    return rooms[host] ?? { cap: 0, left: 0, slots: 0 };
  };
}

/** Fleet uses the same admission snapshot and room as pregate, shards, reviews and hands. */
export function fleetResourceRoom(host: string, inflight: number, body: PlacementBody = 'child-harness',
  now = Date.now(), stateRoot = effectiveInstanceRoot(), inputs?: Inputs,
  store?: { event(row: Record<string, unknown>): void }, bodies?: readonly RunningBody[], checksTypes?: boolean, proof?: boolean): PlacementRoom {
  return fleetRoomReader(now, stateRoot, inputs, store)(host, inflight, body, bodies, checksTypes, proof);
}
