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
import { liveReadinessGate, readinessBlocks, readinessCurrent } from '../host-readiness/index.js';
import { readRecentDispatchCounts, recordHostDispatch } from '../resource-facts/host-spread.js';
import { workerMarket } from '../resource-facts/spot-fact.js';
import type { HostFact } from '../resource-facts/types.js';
import { withOpsValuesText } from '../ops-values/reader.js';
import { fileDeskStore, judgeKind } from './index.js';
import { deskRoot } from './paths.js';

export type Candidate = { proof?: boolean; idleSpot?: boolean; tried?: boolean; host: string; tags?: readonly string[]; free?: number; spent?: number; inflight?: number; route?: RoutePurpose };
const actions = {
  pregate: 'gate-pregate', 'full-gate': 'rail', tsc: 'test-shard', review: 'review',
  'hand-placement': 'hand-tab', 'ta-launch': 'fleet-goal',
} as const;
type Action = typeof actions[keyof typeof actions] | 'mission' | 'release-prepare';
// evidence: the readiness-canary cohort (READINESS-NEW-CHECK-CANARY) for injected worlds · absent = the live registry.
type Inputs = { facts: readonly HostFact[]; slots: ReturnType<typeof parseLandChecksPolicy>['slots'] | null; evidence?: readonly HostFact[] };
type Request = {
  action?: Action;
  key?: string;
  skipped?: Record<string, string>;
  expressHost?: string;
  kind: string;
  purpose: RoutePurpose;
  candidates: Candidate[];
  worldGates?: boolean;
  need?: number;
  allows?: (tags?: readonly string[]) => boolean;
};
type Score = { costClass: number; idleSpot?: boolean; tried?: boolean; assigned: number; host: string; score: number; free: number; ageMs: number; load: number; memAvailGb: number };

/** CPU baseline (⌊cpus ÷ cores⌋); on a spot with a RAM measure, the larger RAM room (⌊GiB ÷ gibPerBatch⌋, never above cpus) —
 *  SPOT-HAND-FLEET-BODY · bounded by max · at least 1 · unmeasured = 1. */
export function fleetBatchCap(cpus: number | null, max: number, cores: number, spotGib?: number | null, gibPerBatch?: number): number {
  if (!(cpus && cpus > 0)) return 1;
  let units = cpus / cores;
  if (spotGib != null && Number.isFinite(spotGib) && gibPerBatch && gibPerBatch > 0) units = Math.max(units, Math.min(cpus, spotGib / gibPerBatch));
  return Number.isFinite(units) ? Math.min(max, Math.max(1, Math.floor(units))) : 1;
}

export function routeSkipReason(why: string) {
  return why.startsWith('no tag ') || why.startsWith('no role ') ? 'tag-mismatch' : 'not-ready';
}

function snapshot(now: number, inputs?: Inputs) {
  const facts = resourceFacts({ now: new Date(now), fresh: true });
  const gate = liveReadinessGate(now, inputs?.evidence);
  const placement = gate.contract?.placement;
  if (!placement || !gate.policy) throw new Error('Missing placement policy');
  const text = withOpsValuesText('land-checks-remote.yaml', readFileSync(capacityPolicyPath(), 'utf8'));
  const policy = parseCapacityPolicy(text);
  const weights = parse(text).placement;
  const weight = (v: number) => {
    if (!Number.isFinite(v)) throw new Error('Invalid placement weight');
    return Math.min(1, Math.max(0, v));
  };
  const slots = inputs?.slots ?? parseLandChecksPolicy(text).slots;
  if (!slots) throw new Error('Missing slot policy');
  return { facts, hosts: inputs?.facts ?? facts.hosts, gate, placement, diskGb: gate.policy.minFreeGb, policy, slots, ...liveHostSlots(now),
    load: weight(weights.load), memory: weight(weights.memory), room: weight(weights.slots) };
}

export function gatePlacement(now = Date.now(), store?: { event(row: Record<string, unknown>): void },
  stateRoot = effectiveInstanceRoot(), inputs?: Inputs) {
  let view: ReturnType<typeof snapshot> | null | undefined;
  return ({ kind, key, purpose, action = (actions as Partial<Record<RoutePurpose, Action>>)[purpose], candidates, worldGates, allows, need = 1, skipped: excluded, expressHost }: Request): string[] => {
    const top: Score[] = [];
    const skipped: Record<string, string> = { ...excluded };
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
      // Select from the entire world, so successive batches cannot each pick a different fixed fallback.
      const pad = purpose === 'ta-launch' || purpose === 'review' || purpose === 'hand-placement';
      const role = view.placement.fixed_fallback[pad ? 'pad' : 'gate'];
      const fallback = view.hosts.filter(f => !f.hq && f.paidApproved && f.health === 'healthy'
        && workerMarket(f) === 'fixed' && f.roles.includes(role) && !newWorkHold(f.host, facts)
        && (!profile?.bundle || capabilityView(f, now, readiness.contract).bundles.includes(profile.bundle))
        && eligibility(f, pad ? 'ta-launch' : 'pregate', undefined, readiness, now).ok)
        .sort((a, b) => a.priority - b.priority || a.host.localeCompare(b.host))[0];
      for (const c of candidates) {
        const host = c.host;
        const f = view.hosts.find(h => h.host === host);
        if (!f || f.hq) { skipped[host] = 'not-ready'; continue; }
        // Recheck the world inside the dispatch pass, including the ordinary test-run lane.
        const borrowed = f.tags?.includes('role:judge-body');
        if (borrowed && (!judgeKind(kind) || f.tags?.includes('role:judge-park') ||
            workerMarket(f) !== 'fixed' || !capabilityView(f, now).bundles.includes('B-REVIEW'))) {
          skipped[host] = 'judge body reserved or draining'; continue;
        }
        if (judgeKind(kind) && f.tags?.includes('role:mission-pad')) { skipped[host] = 'mission pad'; continue; }
        // Desk judge bodies borrow a pregate/hand slot for test-run. Keep that route's
        // safety checks and require the review bundle only for the borrowed body.
        const parityAction = purpose === 'test-run' && c.route ? 'review' : action;
        const binding = parityAction && view.placement.actions[parityAction];
        if (binding?.bundle && (workerMarket(f) !== 'local' || parityAction === 'mission')) {
          const row = capabilityView(f, now, readiness.contract).parity.find(r => r.action === parityAction);
          if (!row?.ready) {
            const gaps = row?.missing.map(path => path.join('+')).join(' or ');
            skipped[host] = `${binding.bundle} missing ${gaps || 'evidence'} (${binding.owner_cell})`;
            continue;
          }
        }
        if (!borrowed && action !== 'release-prepare' && purpose !== 'burst' && workerMarket(f) === 'fixed' && host !== fallback?.host) {
          skipped[host] = 'outside fixed fallback'; continue;
        }
        if (allows && !allows(f.tags)) { skipped[host] = 'tag-mismatch'; continue; }
        if (newWorkHold(host, facts)) { skipped[host] = 'not-ready'; continue; }
        const route = c.route ?? purpose;
        // The conductor's single proof capsule may demonstrate the hand role. All other checks still apply.
        const proof = action === 'fleet-goal' && route === 'ta-launch' && c.proof && f.preemptible;
        const admitted = eligibility(proof ? { ...f, roles: [...f.roles, PURPOSE_ROLE[route]] } : f, route, undefined, readiness, now);
        if (!admitted.ok) { skipped[host] = routeSkipReason(admitted.why); continue; }
        // A hand doing a relayed review never consumes the native reviewer's GitHub/Codex login.
        const runtime = action === 'review' && workerMarket(f) === 'spot'
          ? 'relay' : profile?.runtime;
        if (runtime && runtime !== route) {
          const why = readinessBlocks(f, runtime, view.gate.policy, view.gate.done, view.gate.contract, now);
          if (why) { skipped[host] = why; continue; }
        }
        if (action === 'fleet-goal' && profile?.batches_max && profile.cores_per_batch &&
          (c.inflight ?? 0) >= fleetBatchCap(f.ncpu, profile.batches_max, profile.cores_per_batch,
            f.preemptible ? f.spotProfile?.ramGiB ?? f.memAvailGb : null, profile.spot_gib_per_batch)) {
          skipped[host] = 'batch cap'; continue;
        }
        const ageMs = now - Date.parse(f.loadAt ?? '');
        // LOCAL-FIRST-PLACEMENT: a gate-role host keeps gate_reserve_cores free for gates (the ledger value) instead of going last
        const gateReserve = action === 'fleet-goal' && f.roles.includes(PURPOSE_ROLE.pregate) ? profile?.gate_reserve_cores ?? 0 : 0;
        if (gateReserve > 0 && f.ncpu != null && f.load1 != null && f.ncpu - f.load1 < gateReserve) { skipped[host] = 'gate cores reserved'; continue; }
        if (!(ageMs >= 0 && ageMs <= policy.maxFactAgeMin * 60_000)) { skipped[host] = 'stale or missing facts'; continue; }
        if (!f.ncpu || f.ncpu < 0 || f.load1 == null || f.load1 < 0 || f.memAvailGb == null) { skipped[host] = 'incomplete facts'; continue; }
        const busy = busyWhy(f, policy);
        if (busy) { skipped[host] = busy.includes('RAM') ? 'below RAM floor' : 'overloaded'; continue; }
        const load = f.load1 / f.ncpu;
        if (profile && f.diskFreeMb != null && f.diskFreeMb / 1024 < view.diskGb) { skipped[host] = 'below disk floor'; continue; }
        const check = profile?.mem_gb === 'shard' && (kind === 'isolation' || kind === 'ratchet') ? kind : 'tsc';
        const floor = profile?.mem_gb === 'capacity' || purpose === 'test-run' ? policy.minMemAvailGb ?? 0
          : memFloorGb(check, hostSlots(slots, f), reserveKindOf(f));
        if (f.memAvailGb < floor) { skipped[host] = 'below RAM floor'; continue; }
        const ramSlots = Math.floor((f.memAvailGb - floor) / (slots.memGb[check] ?? slots.memGb.tsc)) + 1;
        // Desk room already debits earlier launches in the pass. The snapshot has not seen them yet.
        const room = Math.min((capOf(host) ?? f.ncpu) - activeOf(host), ramSlots) - (c.spent ?? 0);
        const free = Math.min(c.free ?? Infinity, room);
        if (free < need) { skipped[host] = 'room-0'; continue; }
        const score = view.load * load + view.memory * floor / Math.max(1, f.memAvailGb) + view.room / free;
        top.push({ costClass: hostCostClass(f), ...(action === 'fleet-goal' ? { idleSpot: !!c.idleSpot, tried: !!c.tried } : {}),
          assigned: Math.max(recent[host] ?? 0, c.spent ?? 0, c.inflight ?? 0, activeOf(host)), host, score, free, ageMs, load, memAvailGb: f.memAvailGb });
      }
      // Bound the lead relative to peers with room. A lone survivor can still work.
      // LOCAL-FIRST-PLACEMENT ⊕ SPOT-FIRST-FLEET-AND-GATE: every lane but release-prepare/burst fills local hosts, then spot, then the
      // one fixed fallback — the spread cap works inside one cost class.
      const rank = (h: Score) => action === 'release-prepare' || purpose === 'burst' ? 0 : h.costClass;
      const floors = new Map<number, number>();
      for (const h of top) floors.set(rank(h), Math.min(h.assigned, floors.get(rank(h)) ?? Infinity));
      const maxLead = view.placement.max_lead;
      const capped = (h: Score) => Number(h.assigned >= floors.get(rank(h))! + maxLead);
      top.sort((a, b) => rank(a) - rank(b) || capped(a) - capped(b) || Number(b.host === expressHost) - Number(a.host === expressHost)
        || (action === 'fleet-goal' ? Number(b.idleSpot) - Number(a.idleSpot) || Number(a.tried) - Number(b.tried) || a.score - b.score : 0)
        || a.load - b.load || a.score - b.score);
    }
    const order = top.map(c => c.host);
    const why = !view || (action && !profile) ? 'queued, placement policy unavailable'
      : expressHost && order[0] === expressHost ? 'express slot available'
      : order.length && action === 'fleet-goal' ? 'fleet capacity within share, local first, gate cores reserved'
      : order.length ? 'lowest load within share' : 'queued, no eligible capacity';
    if (order[0] && action === 'test-shard') recordHostDispatch(order[0], action, { stateRoot, nowMs: now });
    const skipReasonCounts: Record<string, number> = {};
    for (const reason of Object.values(skipped)) skipReasonCounts[reason] = (skipReasonCounts[reason] ?? 0) + 1;
    try {
      (store ?? fileDeskStore(deskRoot(stateRoot))).event({
        ev: 'placement', action, kind, key, chosen: order[0] ?? null, top: top.slice(0, 3), why, skipped, skipReasonCounts,
      });
    } catch (error) { console.warn('Gate placement event unavailable', error); }
    return order;
  };
}
