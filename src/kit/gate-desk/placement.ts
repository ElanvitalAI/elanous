import { idlePlacementPenalty } from '../res-organs/idle-capacity.js';
// One read-only guardian snapshot per dispatch pass. Callers supply job-specific
// constraints (capabilities, exclusions, credentials) and candidate hosts.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { hostSlots, parseLandChecksPolicy, memFloorGb, reserveKindOf } from '../../land-graph/land-checks-remote.js';
import { busyWhy, capacityPolicyPath, parseCapacityPolicy } from '../resource-facts/capacity.js';
import { capabilityView } from '../host-readiness/capability.js';
import { resourceFacts } from '../resource-facts/facts.js';
import { eligibility, newWorkHold, PURPOSE_ROLE, type RoutePurpose } from '../resource-facts/route.js';
import { hostCostClass } from '../resource-facts/cost-class.js';
import { liveHostSlots } from '../stage-slots/live.js';
import type { PlacementProfile } from '../host-readiness/contract.js';
import { liveReadinessGate, readinessBlocks, readinessCurrent } from '../host-readiness/index.js';
import { readRecentDispatchCounts, recordHostDispatch } from '../resource-facts/host-spread.js';
import { workerMarket } from '../resource-facts/spot-fact.js';
import { loadTscRadiusPolicy } from '../tsc-radius/live.js';
import { effectiveReserveGb } from '../tsc-radius/slot-ledger.js';
import type { HostFact } from '../resource-facts/types.js';
import { opsNumber, withOpsValuesText } from '../ops-values/reader.js';
import { fileDeskStore, judgeKind } from './index.js';
import { deskRoot } from './paths.js';
import { clearInformationalBinding, requestFleetHeal } from '../failure-inbox/index.js';

export type Candidate = { bodies?: readonly RunningBody[]; proof?: boolean; idleSpot?: boolean; tried?: boolean; host: string; tags?: readonly string[]; free?: number; spent?: number; inflight?: number; route?: RoutePurpose };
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
  /** Observers only: name every refusal of a host, not just the first. The answer itself does not change. */
  explain?: boolean;
  action?: Action;
  key?: string;
  skipped?: Record<string, string>;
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
};
type Score = { costClass: number; idleSpot?: boolean; tried?: boolean; assigned: number; host: string; score: number; free: number; ageMs: number; load: number; memAvailGb: number; busy?: boolean };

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

/** One running body (each goal of a batch has its own). `at` = when it was placed · absent = treated as just placed. */
export type RunningBody = PlacementBody | { readonly body: PlacementBody; readonly at?: string };
type BodyCosts = Pick<PlacementProfile, 'body_gib'>;
/** The one rule for running work: what was placed within one fact window of the measurement is still charged, the rest is already in it.
 *  An unknown time is charged. */
export const unsettled = <T extends { readonly at?: string }>(work: readonly T[], loadAt: string | null | undefined, windowMs: number): T[] =>
  work.filter(w => !(Date.parse(w.at ?? '') <= Date.parse(loadAt ?? '') - windowMs));
/** What the running bodies still owe the measurement. The measured free RAM and load already hold a settled body; charging it again
 *  closed hosts with room. Only a body placed within one fact window of the measurement is charged. */
export function unmeasuredBodies(p: BodyCosts, running: readonly RunningBody[], loadAt: string | null | undefined, windowMs: number): { count: number; gib: number } {
  const gib = p.body_gib ?? {}, heaviest = Math.max(0, ...Object.values(gib));
  const fresh = unsettled(running.map(r => typeof r === 'string' ? { body: r } : r), loadAt, windowMs);
  return { count: fresh.length, gib: fresh.reduce((sum, r) => sum + (gib[r.body] ?? heaviest), 0) };
}

/** How many fleet batches one host runs at once. Admission and the fleet stage cap both read this one function: two formulas gave a
 *  16-core host 8 batches here and 2 in the stage cap, and the fleet stopped at 13 with room left (12-22 13:27).
 *  With a body the limit is that body's measured RAM, above what one type check needs, and its cores. A plain count made a subagent
 *  as heavy as a mission (12-22); `batches_max` remains for work whose cost nobody measured. */
export function hostBatchLimit(p: Pick<PlacementProfile, 'batches_max' | 'cores_per_batch' | 'spot_gib_per_batch' | 'body_gib' | 'body_cores'>,
  f: Pick<HostFact, 'ncpu' | 'memAvailGb' | 'preemptible' | 'spotProfile'> & Partial<Pick<HostFact, 'load1'>>, floorGb: number, body: PlacementBody | 'tsc' | undefined, inflight: number, owed?: { count: number; gib: number }): number {
  const gib = body && p.body_gib?.[body];
  if (!gib) return fleetBatchCap(f.ncpu, p.batches_max!, p.cores_per_batch!, f.preemptible ? f.spotProfile?.ramGiB ?? f.memAvailGb : null, p.spot_gib_per_batch);
  if (!f.ncpu || f.memAvailGb == null) return Math.max(1, inflight);
  const byRam = Math.floor(Math.max(0, f.memAvailGb - Math.max(floorGb, typecheckKeepGb(f)) - (owed?.gib ?? inflight * gib)) / gib);
  if (!p.body_cores) return Math.min(p.batches_max!, f.ncpu, inflight + byRam);
  const byCpu = Math.floor(Math.max(0, f.ncpu - (f.load1 ?? 0) - (owed?.count ?? inflight) * p.body_cores) / p.body_cores);
  return inflight + Math.min(byRam, byCpu);   // no count on top: a settled body's cost is in the load and the RAM
}

export function routeSkipReason(why: string) {
  return why.startsWith('no tag ') || why.startsWith('no role ') ? 'tag-mismatch' : 'not-ready';
}

export function placementPolicy() {
  const text = withOpsValuesText('land-checks-remote.yaml', readFileSync(capacityPolicyPath(), 'utf8'));
  const policy = parseCapacityPolicy(text);
  return { text, policy, slots: parseLandChecksPolicy(text).slots };
}

function snapshot(now: number, inputs?: Inputs) {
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
  return { facts, hosts: inputs?.facts ?? facts.hosts, gate, placement, diskGb: gate.policy.minFreeGb, policy, slots, ...liveHostSlots(now),
    load: weight(weights.load), memory: weight(weights.memory), room: weight(weights.slots) };
}

export function gatePlacement(now = Date.now(), store?: { event(row: Record<string, unknown>): void },
  stateRoot = effectiveInstanceRoot(), inputs?: Inputs) {
  let view: ReturnType<typeof snapshot> | null | undefined;
  return ({ kind, key, purpose, action = (actions as Partial<Record<RoutePurpose, Action>>)[purpose], candidates, worldGates, allows, need = 1, body, rooms, skipped: excluded, expressHost, first, explain }: Request): string[] => {
    if (rooms) for (const host of Object.keys(rooms)) delete rooms[host];
    const top: Score[] = [];
    const bundleMisses = new Map<string, { action: string; bundle: string; owner_cell: string; reason: string }>();
    const bindingHosts = new Map<string, Set<string>>();
    const skipped: Record<string, string> = { ...excluded };
    const details: Record<string, string> = {};
    const all: Record<string, string[]> = {};
    if (view === undefined) {
      try { view = snapshot(now, inputs); } catch (error) {
        console.warn('Gate placement snapshot unavailable', error);
        view = null;
      }
    }
    const profile = action && view?.placement.actions[action];
    const recent = action === 'test-shard' ? readRecentDispatchCounts({ stateRoot, nowMs: now, purpose: action }) : {};
    if (view && (!action || profile)) {
      const { facts, slots, policy, capOf, activeOf, gate: readiness } = view;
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
          const route = eligibility(f, purpose, undefined, readiness);
          if (!route.ok) skipped[f.host] = routeSkipReason(route.why);
        }
      }
      const weight = action === 'mission' ? view.placement.actions['fleet-goal'] : profile;
      // Every body keeps a work folder. Those placed after the measurement are not in the free space yet.
      // An unknown free space takes nothing: a full disk stops everything on the host.
      const folder = body && weight?.body_disk_gib?.[body];
      const owedOf = (f: HostFact, c?: Request['candidates'][number]) => c?.bodies && unmeasuredBodies(weight ?? {}, c.bodies, f.loadAt, policy.maxFactAgeMin * 60_000);
      const byDiskOf = (f: HostFact, c?: Request['candidates'][number]): number => folder
        ? Math.floor(((f.diskFreeMb ?? 0) / 1024 - view!.diskGb) / folder) - (owedOf(f, c)?.count ?? c?.inflight ?? 0) : Infinity;
      // Select from the entire world, so successive batches cannot each pick a different fixed fallback.
      const pad = purpose === 'cheap-check' || purpose === 'ta-launch' || purpose === 'review' || purpose === 'hand-placement';
      // The fixed pads (up to the policy's count) and the one fixed gate. A judge body lent by the hand lane counts as a pad (JUDGE-USES-HAND-PAD).
      const fixedOf = (pad: boolean, lane: RoutePurpose, fits: (f: HostFact) => boolean = () => true) => view!.hosts.filter(f => !f.hq && f.paidApproved && f.health === 'healthy'
        && workerMarket(f) === 'fixed' && f.roles.includes(view!.placement.fixed_fallback[pad ? 'pad' : 'gate']) && !newWorkHold(f.host, facts)
        && eligibility(f, lane, undefined, readiness, now).ok && fits(f))
        .sort((a, b) => {
          const ready = (f: HostFact) => !profile?.bundle || capabilityView(f, now, readiness.contract).bundles.includes(profile.bundle);
          // An overloaded machine refuses the work anyway: as the one fallback it kept an idle peer out (12-22 aws9 load 14.7/8 · 828a 0.5/16).
          // So does one whose disk has no room for this work.
          const busy = (f: HostFact) => busyWhy(f, view!.policy) !== null || (profile && f.diskFreeMb != null && f.diskFreeMb / 1024 < view!.diskGb)
            || byDiskOf(f, candidates.find(c => c.host === f.host)) <= 0;
          return Number(busy(a)) - Number(busy(b)) || Number(ready(b)) - Number(ready(a)) || a.priority - b.priority || a.host.localeCompare(b.host);
        }).slice(0, pad ? view!.placement.fixed_pads_max ?? 1 : 1);
      const fallbacks = fixedOf(pad, purpose === 'cheap-check' ? purpose : pad ? 'ta-launch' : 'pregate');
      const lentPads = judgeKind(kind) && candidates.some(c => c.route === 'hand-placement')
        ? fixedOf(true, 'hand-placement', f => !fallbacks.some(p => p.host === f.host) && !f.tags?.includes('role:mission-pad') && (!allows || allows(f.tags))) : fallbacks;
      for (const c of candidates) {
        const host = c.host;
        const f = view.hosts.find(h => h.host === host);
        if (!f || f.hq) { skipped[host] = 'not-ready'; continue; }
        // The first refusal decides. An observer (`explain`) hears every one: fixing the first alone opens nothing when three hold.
        const refusals: string[] = [];
        const refuse = (why: string, detail = why): boolean => {
          if (!refusals.length) { skipped[host] = why; if (detail !== why) details[host] = detail; }
          refusals.push(detail);
          return !explain;
        };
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
        if (!first && !borrowed && action !== 'release-prepare' && purpose !== 'burst' && workerMarket(f) === 'fixed'
          && !(c.route === 'hand-placement' ? lentPads : fallbacks).some(p => p.host === host)) {
          if (refuse('outside fixed fallback')) continue;
        }
        if (allows && !allows(f.tags)) { refuse('tag-mismatch'); all[host] = refusals; continue; }
        const reserved = newWorkHold(host, facts);
        if (reserved && refuse('not-ready', reserved)) continue;
        const route = c.route ?? purpose;
        // The conductor's single proof capsule may demonstrate the hand role. All other checks still apply.
        const proof = action === 'fleet-goal' && route === 'ta-launch' && c.proof && f.preemptible;
        const admitted = eligibility(proof ? { ...f, roles: [...f.roles, PURPOSE_ROLE[route]] } : f, route, undefined, readiness, now);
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
        const ageMs = now - Date.parse(f.loadAt ?? '');
        // LOCAL-FIRST-PLACEMENT: a gate-role host keeps gate_reserve_cores free for gates (the ledger value) instead of going last
        const gateReserve = action === 'fleet-goal' && f.roles.includes(PURPOSE_ROLE.pregate) ? profile?.gate_reserve_cores ?? 0 : 0;
        if (gateReserve > 0 && f.ncpu != null && f.load1 != null && f.ncpu - f.load1 < gateReserve) { if (refuse('gate cores reserved')) continue; }
        if (!(ageMs >= 0 && ageMs <= policy.maxFactAgeMin * 60_000)) { refuse('stale or missing facts'); all[host] = refusals; continue; }
        if (![f.ncpu, f.load1, f.memAvailGb].every(n => typeof n === 'number' && Number.isFinite(n)) || !f.ncpu || f.ncpu < 0 || f.load1 == null || f.load1 < 0 || f.memAvailGb == null) { refuse('incomplete facts'); all[host] = refusals; continue; }
        const busy = busyWhy(f, policy);
        if (busy && (!first || busy.includes('RAM')) && refuse(busy.includes('RAM') ? 'below RAM floor' : 'overloaded', busy)) continue;
        const load = f.load1 / f.ncpu;
        if (profile && f.diskFreeMb != null && f.diskFreeMb / 1024 < view.diskGb && refuse('below disk floor')) continue;
        const check = profile?.mem_gb === 'shard' && (kind === 'isolation' || kind === 'ratchet') ? kind : 'tsc';
        const floor = profile?.mem_gb === 'capacity' || purpose === 'test-run' ? policy.minMemAvailGb ?? 0
          : memFloorGb(check, hostSlots(slots, f), reserveKindOf(f));
        if (f.memAvailGb < floor && !refusals.some(r => r.includes('RAM')) && refuse('below RAM floor')) continue;
        const ramSlots = Math.floor((f.memAvailGb - floor) / (slots.memGb[check] ?? slots.memGb.tsc)) + 1;
        // Desk room already debits earlier launches in the pass. The snapshot has not seen them yet.
        const room = Math.min((capOf(host) ?? f.ncpu) - activeOf(host), ramSlots) - (c.spent ?? 0);
        const gib = body && weight?.body_gib?.[body];
        if (body && !(typeof gib === 'number' && gib > 0)) { refuse('body policy unavailable'); all[host] = refusals; continue; }
        // Occupancy is charged by recorded body; old rows use the heaviest policy allowance.
        const owed = owedOf(f, c);
        const batchCap = (action === 'fleet-goal' || action === 'mission') && weight?.batches_max && weight.cores_per_batch
          ? hostBatchLimit(weight, f, floor, body, c.inflight ?? 0, owed)
          : room;
        const byDisk = byDiskOf(f, c);
        if (byDisk <= 0 && refuse('below disk floor', `${f.diskFreeMb == null ? 'unknown' : Math.floor(f.diskFreeMb / 1024)} GiB disk free (${view.diskGb} kept) holds no further ${body} of ${folder} GiB`)) continue;
        const left = Math.max(0, Math.min(batchCap - (c.inflight ?? 0), byDisk));
        if ((action === 'fleet-goal' || action === 'mission') && left <= 0
          && refuse('batch cap', gib && !(byDisk <= 0) ? `no room for one more ${body}: ${f.memAvailGb} GiB free (${Math.max(floor, typecheckKeepGb(f))} kept for a type check, ${gib} each) · ${(f.ncpu - f.load1).toFixed(1)} cores free (${weight?.body_cores ?? 0} each)` : undefined)) continue;
        if (refusals.length) { all[host] = refusals; continue; }
        const free = Math.min(c.free ?? Infinity, room);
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
        top.push({ costClass: hostCostClass(f), ...(action === 'fleet-goal' ? { idleSpot: !!c.idleSpot, tried: !!c.tried } : {}),
          assigned: Math.max(recent[host] ?? 0, c.spent ?? 0, c.inflight ?? 0, activeOf(host)), host, score, free, ageMs, load, memAvailGb: f.memAvailGb, ...(first && busy ? { busy: true } : {}) });
      }
      // Measure the binding against hosts that passed every ordinary routing/capacity guard.
      // Local hosts cannot dilute a non-local outage; exactly the policy limit still enforces.
      const informational = new Set<string>();
      const limit = opsNumber('resource-readiness.yaml#canary.max_drop_percent', stateRoot);
      for (const [boundAction, hosts] of bindingHosts) {
        const dropped = [...hosts].filter(host => bundleMisses.get(host)?.action === boundAction).sort();
        if (dropped.length * 100 <= hosts.size * limit) {
          // Bookkeeping only: an unreadable inbox or a held lock must never stop a placement that used to succeed (review 50632).
          try { clearInformationalBinding(stateRoot, now, boundAction); }
          catch (error) { console.error(`BINDING_CLEAR_SKIPPED ${boundAction}: ${String((error as Error)?.message ?? error).slice(0, 160)}`); }
          continue;
        }
        informational.add(boundAction);
        const binding = view.placement.actions[boundAction]!;
        const alarm = { ev: 'bundle-binding-canary', action: boundAction, bundle: binding.bundle,
          to: ['GUARDIAN', binding.owner_cell], owner_cell: binding.owner_cell, mode: 'informational',
          before: hosts.size, after: hosts.size - dropped.length, max_drop_percent: limit, dropped,
          reasons: Object.fromEntries(dropped.map(host => [host, bundleMisses.get(host)!.reason])) };
        (store ?? fileDeskStore(deskRoot(stateRoot))).event(alarm);
        requestFleetHeal(stateRoot, now,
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
      top.sort((a, b) => rank(a) - rank(b) || capped(a) - capped(b) || Number(b.host === expressHost) - Number(a.host === expressHost)
        || (action === 'fleet-goal' ? Number(b.idleSpot) - Number(a.idleSpot) || Number(a.tried) - Number(b.tried) || a.score - b.score : 0)
        || a.load - b.load || a.score - b.score);
    }
    const order = top.map(c => c.host);
    if (rooms) for (const c of candidates) if (!rooms[c.host] && skipped[c.host]) rooms[c.host] = { cap: 0, left: 0, slots: 0, why: skipped[c.host], ...(details[c.host] && { detail: details[c.host] }), ...(all[c.host] && { all: all[c.host] }) };
    const why = !view || (action && !profile) ? 'queued, placement policy unavailable'
      : expressHost && order[0] === expressHost ? 'express slot available'
      : order.length && action === 'fleet-goal' ? 'fleet capacity within share, local first, gate cores reserved'
      : order.length ? 'lowest load within share' : 'queued, no eligible capacity';
    if (order[0] && action === 'test-shard') recordHostDispatch(order[0], action, { stateRoot, nowMs: now });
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
export function fleetRoomReader(now = Date.now(), stateRoot = effectiveInstanceRoot(), inputs?: Inputs, store?: { event(row: Record<string, unknown>): void }, explain = false) {
  const place = gatePlacement(now, store, stateRoot, inputs);
  return (host: string, inflight: number, body: PlacementBody = 'child-harness', bodies?: readonly RunningBody[]): PlacementRoom => {
    const rooms: Record<string, PlacementRoom> = {};
    place({ purpose: 'ta-launch', kind: 'fleet-batch',
      action: body === 'codex-mission' ? 'mission' : 'fleet-goal', body, rooms, explain, candidates: [{ host, inflight, bodies }] });
    return rooms[host] ?? { cap: 0, left: 0, slots: 0 };
  };
}

/** Fleet uses the same admission snapshot and room as pregate, shards, reviews and hands. */
export function fleetResourceRoom(host: string, inflight: number, body: PlacementBody = 'child-harness',
  now = Date.now(), stateRoot = effectiveInstanceRoot(), inputs?: Inputs,
  store?: { event(row: Record<string, unknown>): void }, bodies?: readonly RunningBody[]): PlacementRoom {
  return fleetRoomReader(now, stateRoot, inputs, store)(host, inflight, body, bodies);
}
