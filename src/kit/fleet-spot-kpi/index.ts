import { existsSync, mkdirSync, readFileSync, statSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { seatStateRoot } from '../../seat/seat-identity.js';
import { resRoot } from '../../res-graphs/burst.js';
import type { SpotFleet, SpotFacts, SpotWorker, OnDemandVm } from '../../res-graphs/spot-workers.js';
import type { Ledger } from '../fleet-conductor/graph-nodes.js';
import { spotDrain } from '../../worker/spot-park.js';
import { opsNumber } from '../ops-values/reader.js';
import { readTailRows } from '../pipeline-check/probes.js';
import { loadLiaisonMap } from '../liaison/index.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { writeJsonAtomic } from '../homeostasis/ledger.js';
import { busPost } from '../../op-context-bus/bus.js';
import { hostDispatchLedgerPath } from '../resource-facts/host-spread.js';
import { parseResourceLedgerEvents, resourceLedgerPath, type ResourceLedgerEvent } from '../../resource-ledger/resource-ledger.js';
import { emptyWorldFold, foldWorld, foldWorldInto, type WorldFold } from '../../resource-ledger/world-registry.js';
import type { WorldLedgerEvent, WorldOnDemandReviewEvent } from '../../resource-ledger/world-ledger-events.js';

const hour = 3_600_000;
const read = <T>(file: string): T | null => { try { return JSON.parse(readFileSync(file,'utf8')); } catch { return null; } };
const value = (root: string, key: string) => opsNumber('fleet-spot-kpi.yaml#' + key, root);
const ratio = (a: number, b: number) => b ? a / b : null;
const terminal = new Set(['gone','failed','retired']);
const isParking = (w: SpotWorker) => w.state === 'draining' || Boolean(w.notice);
const RETIRED_REGISTRY_STATES = new Set(['retired', 'removed']);
const NON_SELECTION_RES_ACTIONS = new Set(['status', 'vm-stop', 'retire']);

function selectedHostFromDecision(e: ResourceLedgerEvent): string | null {
  if (e.event === 'res-decision') {
    if (e.row.decision !== 'allow' || NON_SELECTION_RES_ACTIONS.has(e.row.action)) return null;
    return e.row.host;
  }
  if (e.event === 'alloc.grant') return e.resource.type === 'host' ? e.resource.host : null;
  if (e.event === 'lease.granted') return e.host;
  if (e.event === 'lease-created') return e.lease.host;
  if (e.event === 'guardian-host-lease') return e.record.state === 'active' ? e.record.request.host : null;
  if (e.event === 'guardian-host-lease-admitted') return e.host;
  return null;
}

function isHostRetiredOrRemoved(fold: WorldFold, host: string): boolean {
  const needle = host.trim();
  if (!needle) return false;
  const canonical = fold.m.get(`host:${needle}`) ?? fold.m.get(`vm:${needle}`);
  if (canonical) return RETIRED_REGISTRY_STATES.has(String(canonical.meta.registryState ?? ''));
  for (const actor of fold.m.values()) {
    if (actor.kind !== 'host' && actor.kind !== 'vm') continue;
    const actorHost = actor.host ?? actor.id.replace(/^(host|vm):/u, '');
    if (actorHost !== needle) continue;
    if (RETIRED_REGISTRY_STATES.has(String(actor.meta.registryState ?? ''))) return true;
  }
  return false;
}

/** Count host-selection decisions in the resource ledger that chose a host marked retired or removed at decision time. */
export function countRetiredHostSelections(events: readonly (ResourceLedgerEvent | WorldLedgerEvent)[]): { count: number; hosts: string[] } {
  const fold = emptyWorldFold();
  let count = 0;
  const hosts = new Set<string>();
  for (const e of events) {
    if (e.event === 'world-actor' || e.event === 'world-sweep' || e.event === 'world-control') {
      foldWorldInto(fold, [e]);
      continue;
    }
    const host = selectedHostFromDecision(e as ResourceLedgerEvent);
    if (host && isHostRetiredOrRemoved(fold, host)) {
      count++;
      hosts.add(host);
    }
  }
  return { count, hosts: [...hosts].sort() };
}

export interface AlwaysOnDemandFinding {
  readonly host: string;
  readonly justification: WorldOnDemandReviewEvent['justification'];
  readonly keep: boolean;
  readonly reason: string;
  readonly firstSeenMs: number | null;
}

/** Shared always-on on-demand justification inspector used by both KPI measurement and guardian daily/re-review. */
export function inspectAlwaysOnDemand(
  events: readonly (ResourceLedgerEvent | WorldLedgerEvent)[],
  roster: { ts?: string; vms?: readonly OnDemandVm[] } | null,
  fleet: SpotFleet | null,
  nowMs: number,
  maxFactAgeMin: number,
): AlwaysOnDemandFinding[] {
  const now = new Date(nowMs);
  const day = new Date(nowMs + 9 * hour).toISOString().slice(0, 10);
  const burstWorkers = new Set((fleet?.workers ?? []).filter(w => !terminal.has(w.state)).map(w => w.host));
  const observedAt = Date.parse(roster?.ts ?? '');
  const ageMin = Number.isFinite(observedAt) ? (nowMs - observedAt) / 60_000 : Infinity;
  const fixed = new Set(ageMin >= 0 && ageMin <= maxFactAgeMin
    ? (roster?.vms ?? []).filter(v => v.status === 'running' && v.inMap && !v.protect).map(v => v.host) : []);

  const firstSeen = new Map<string, number>();
  for (const e of events) {
    if (e.event !== 'world-actor') continue;
    const actor = e.actor as { id?: string; host?: string };
    const host = actor.host ?? actor.id?.replace(/^(host|vm):/u, '');
    const t = Date.parse(e.at);
    if (host && Number.isFinite(t)) {
      const prev = firstSeen.get(host);
      if (prev === undefined || t < prev) firstSeen.set(host, t);
    }
  }

  const hosts = new Map<string, { meta: Record<string, unknown>; fixedVm: boolean; excluded: boolean }>();
  for (const actor of foldWorld(events, now).actors) {
    if (actor.kind !== 'host' && actor.kind !== 'vm') continue;
    const host = actor.host ?? actor.id.replace(/^(host|vm):/u, '');
    const fields = { ...actor.meta, ...(actor.wake === 'always' && actor.meta.alwaysOn === undefined ? { alwaysOn: true } : {}) };
    const excluded = actor.declaredState === 'off' || ['retired', 'removed'].includes(String(actor.meta.registryState))
      || actor.meta.kind === 'service' || actor.meta.preemptible === true || actor.meta.market === 'spot';
    const prior = hosts.get(host);
    hosts.set(host, {
      meta: { ...prior?.meta, ...fields },
      fixedVm: prior?.fixedVm === true || actor.kind === 'vm' || actor.meta.paid === true || fixed.has(host),
      excluded: prior?.excluded === true || excluded,
    });
  }

  const out: AlwaysOnDemandFinding[] = [];
  for (const [host, { meta, fixedVm, excluded }] of hosts) {
    if (!host || !fixedVm || excluded || burstWorkers.has(host)) continue;
    if (meta.alwaysOn !== true && (meta.alwaysOn === false || !fixed.has(host))) continue;
    const evidence = meta.justification as Partial<NonNullable<WorldOnDemandReviewEvent['justification']>> | undefined;
    const { workKind, spotUnfitReason, reviewDate } = evidence ?? {};
    const parsed = typeof reviewDate === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(reviewDate) ? new Date(reviewDate) : null;
    const validDate = parsed && !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === reviewDate;
    const justification = typeof workKind === 'string' && workKind.trim()
      && typeof spotUnfitReason === 'string' && spotUnfitReason.trim()
      && validDate && reviewDate
      ? { workKind, spotUnfitReason, reviewDate } : null;
    const keep = justification !== null && justification.reviewDate > day;
    out.push({
      host, justification, keep,
      firstSeenMs: firstSeen.get(host) ?? (Number.isFinite(observedAt) ? observedAt : null),
      reason: keep ? 'Measured spot-unfit justification current'
        : justification ? 'Justification review date due or expired; OP approval required' : 'Justification missing or incomplete; OP approval required',
    });
  }
  return out;
}
/** FLEET-CANDIDATES-TRUTH (12-22): a goal run succeeds only with a usable PR. The ledger status `done` also covers goals closed because
 *  the board or main already had them: one hour read «22/0» while 1 of 9 harvested goals had a PR. Runs = goals of harvested and lost
 *  batches; a PR HQ opened from a host's branch after harvest counts for its run. A row without its count = the hour is unmeasured. */
export function goalRuns(events: readonly Record<string, unknown>[], lostGoals: number): { usable: number; ended: number } | null {
  let usable = 0, ended = lostGoals;
  for (const e of events) {
    if (e.kind === 'hq-shipped' && e.pr) usable++;
    if (e.kind !== 'batch-harvested' || e.triageOnly === true) continue;
    if (!Number.isSafeInteger(e.goals) || !Number.isSafeInteger(e.usablePrs)) return null;
    usable += e.usablePrs as number;
    if (e.interrupted !== true) ended += e.goals as number;
  }
  return { usable, ended };
}
/** Existing ledgers only. Missing/stale snapshots cannot prove an empty queue or idle supply. */
export function jointKpi(root = elanousStateRoot(), now = Date.now(), res = resRoot(process.env.ELANOUS_SEAT_STATE ?? seatStateRoot())) {
  const dir = join(root,'loop-agents/fleet-conductor'), spot = join(res,'spot-workers');
  const ledger = read<Ledger>(join(dir,'ledger.json')), fleet = read<SpotFleet>(join(spot,'fleet.json'));
  const facts = read<SpotFacts>(join(spot,'facts.json'));
  const age = value(root,'max_age_min') * 60_000, bytes = value(root,'tail_bytes');
  const fresh = (at: number) => now >= at && now-at <= age;
  const currentFleet = !!ledger && fresh(statSync(join(dir,'ledger.json')).mtimeMs);
  const currentSpot = !!fleet && !!facts && fresh(Date.parse(facts.at));
  function events(file: string) {
    if (!existsSync(file)) return null;
    const rows = readTailRows(file,bytes);
    // A bounded tail must cover the entire requested window before its counts are trusted.
    return { rows, truncated: statSync(file).size > bytes };
  }
  const fe = events(join(dir,'events.jsonl')), se = events(join(spot,'events.jsonl'));
  const goals = Object.values(ledger?.goals ?? {}), batches = Object.values(ledger?.batches ?? {});
  const workers = (fleet?.workers ?? []).filter(w => w.market === 'spot');
  const live = workers.filter(w => !terminal.has(w.state));
  const parking = live.filter(isParking);
  const active = live.filter(w => w.state === 'ready' && !w.notice);
  const ready = active.length;
  const parkingSpots = currentSpot ? parking.length : null;
  const activeSpots = currentSpot ? active.length : null;
  const isBusySpot = (w: SpotWorker) => batches.some(b => b.host === w.host && b.state === 'placed') || Boolean(facts?.desk?.[w.host]);
  const busySpots = currentSpot && currentFleet ? active.filter(isBusySpot).length : null;
  const backlog = currentFleet ? goals.filter(g => ['routed','written','verified'].includes(g.status)).length : null;
  const busyJobs = batches.filter(b => b.state === 'placed' && live.some(w => w.host === b.host)).reduce((n,b) => n+b.goals.length,0);
  const idle = active.filter(w => (w.idleSince || w.zeroWorkSince) && !isBusySpot(w)).length;
  const idleOverMin = value(root, 'idle_over_min');
  const idleOverLimitCount = currentSpot && currentFleet ? active.filter(w => {
    if (isBusySpot(w)) return false;
    const idleAt = Date.parse(w.idleSince ?? w.zeroWorkSince ?? '');
    return Number.isFinite(idleAt) && (now - idleAt) > idleOverMin * 60_000;
  }).length : null;
  const idleRows = live.filter(w => w.state === 'ready' && (w.idleSince || w.zeroWorkSince) && !isBusySpot(w));
  // SPOT-KEY-CARRIES-NOTICE: spots that get no new work because the cloud advised that it may take them back, and that have nothing to do.
  const advisedIdle = currentSpot && currentFleet ? idleRows.filter(w => spotDrain(root,w.host,now)?.signal === 'rebalance').map(w => w.host) : null;
  const idleRatio = currentSpot && currentFleet ? ratio(idle,live.length) : null;
  const activeUtilization = currentSpot && currentFleet ? ratio(busySpots ?? 0, active.length) : null;
  const counts: Record<string,number> = {};
  for (const w of workers) counts[w.provider + '/' + w.state] = (counts[w.provider + '/' + w.state] ?? 0)+1;
  const lead = read<{at:number;canary_pass_ratio:number|null}>(join(root,'loop-agents/fleet-lead/last-tick.json'));
  const canary = lead && fresh(lead.at) ? lead.canary_pass_ratio : null;
  const rows = [value(root,'short_hours'), value(root,'long_hours')].map(hours => {
    const since = now-hours*hour, within = (at: string | undefined) => Date.parse(at ?? '') > since && Date.parse(at ?? '') <= now;
    const covered = (e: typeof fe) => e && (!e.truncated || Date.parse(String(e.rows[0]?.ts)) <= since);
    const ev = fe?.rows.filter(e => within(String(e.ts))) ?? [];
    const placed = ev.filter(e => e.kind === 'placed');
    const mix: Record<string,number> = {};
    for (const e of placed) for (const id of Array.isArray(e.goals) ? e.goals : []) {
      const kind = ledger?.goals[String(id)]?.kind ?? 'unknown'; mix[kind] = (mix[kind] ?? 0)+1;
    }
    const isTriageOnly = (b: { goals: readonly string[] }) => b.goals.length > 0 && b.goals.every(id => !!ledger?.goals[id]?.triage);
    const lostGoals = batches.filter(b => within(b.lostAt) && !isTriageOnly(b)).reduce((n,b) => n+b.goals.length,0);
    const runs = ledger && covered(fe) ? goalRuns(ev,lostGoals) : null;
    const harvested = covered(fe) ? ev.filter(e => e.kind === 'batch-harvested' && e.triageOnly !== true).reduce((n,e) => n+Number(e.envelopes ?? 0),0) : null;
    let spend = 0, idleHours = 0, activeSpotHours = 0, idleKnown = !!ledger;
    for (const w of workers) {
      const end = Math.min(now, Date.parse(w.endedAt ?? (terminal.has(w.state) ? w.stateAt : new Date(now).toISOString())));
      spend += Math.max(0,end-Math.max(since,Date.parse(w.launchedAt)))/hour*w.hourlyUsd;
      const joined = se?.rows.find(e => e.kind === 'onboard' && e.host === w.host && Date.parse(String(e.ts)) >= Date.parse(w.launchedAt));
      const readyAt = Date.parse(joined ? String(joined.ts) : w.state === 'ready' ? w.stateAt : '');
      if (!Number.isFinite(readyAt) && end > since && terminal.has(w.state)) idleKnown = false;
      if (Number.isFinite(readyAt) && end > Math.max(since, readyAt)) {
        activeSpotHours += (end - Math.max(since, readyAt)) / hour;
      }
      let cursor = Math.max(since,readyAt);
      const spans = batches.filter(b => b.host === w.host).map(b => [Date.parse(b.at),Date.parse(b.finishedAt ?? b.lostAt ?? (b.state === 'placed' ? new Date(now).toISOString() : ''))])
        .filter(([a,b]) => Number.isFinite(a) && Number.isFinite(b)).sort((a,b) => a[0]!-b[0]!);
      for (const [a,b] of spans) {
        if (a! > cursor) idleHours += Math.max(0,Math.min(a!,end)-cursor)/hour;
        cursor = Math.max(cursor,b!);
      }
      if (Number.isFinite(cursor)) idleHours += Math.max(0,end-cursor)/hour;
    }
    const cold = (se?.rows ?? []).filter(e => e.kind === 'onboard' && within(String(e.ts))).flatMap(e => {
      const w = workers.find(w => w.host === e.host);
      const ms = Date.parse(String(e.ts))-Date.parse(w?.launchedAt ?? ''); return ms >= 0 ? [ms/1000] : [];
    }).sort((a,b) => a-b);
    return { hours, placed: covered(fe) ? placed.reduce((n,e) => n+(Array.isArray(e.goals) ? e.goals.length : 0),0) : null,
      harvested, usablePrGoals: runs?.usable ?? null, endedGoals: runs?.ended ?? null,
      usablePrRatio: runs ? ratio(runs.usable,runs.ended) : null, canary, workKinds: covered(fe) ? mix : null,
      spots: fleet ? counts : null, readyRatio: currentSpot ? ratio(ready,live.length) : null,
      busyRatio: currentFleet && currentSpot ? ratio(busyJobs,live.length) : null,
      // Idle relative to fleet jobs: ready lifetime minus the union of batch execution intervals.
      idleSpotHours: currentSpot && currentFleet && idleKnown ? idleHours : null,
      activeSpotHours: currentSpot && idleKnown ? activeSpotHours : null,
      evictions: fleet ? new Set((fleet.preemptions ?? []).filter(p => within(p.t ?? p.at ?? p.seenAt)).map(p => p.host + '/' + (p.t ?? p.at ?? p.seenAt))).size : null,
      lostJobs: ledger ? batches.filter(b => b.market === 'spot' && within(b.lostAt) && !isTriageOnly(b)).reduce((n,b) => n+b.goals.length,0) : null,
      coldStartP50Sec: covered(se) && cold.length ? cold[Math.floor((cold.length-1)/2)] : null,
      usdPerHour: currentSpot ? live.reduce((n,w) => n+w.hourlyUsd,0) : null,
      costPerHarvestedGoal: fleet && harvested ? spend/harvested : null };
  });
  const longHours = value(root, 'long_hours');
  const longRow = rows[1];
  const spotDailyUtilization = currentSpot && currentFleet
    ? (longRow && longRow.idleSpotHours !== null && longRow.activeSpotHours !== null && longRow.activeSpotHours > 0
      ? Math.max(0, Math.min(1, (longRow.activeSpotHours - longRow.idleSpotHours) / longRow.activeSpotHours))
      : activeUtilization)
    : null;

  const retiredHostSelectionTarget = value(root, 'retired_host_selections_max');
  let retiredHostSelectionCount: number | null = null;
  let retiredHostSelectionHosts: string[] = [];
  let unjustifiedOnDemandHours: number | null = null;
  let unjustifiedOnDemandHosts: string[] = [];
  const worldFile = resourceLedgerPath(root);
  const rosterFile = join(res, 'vm-roster', 'snapshot.json');
  const worldExists = existsSync(worldFile);
  // Count recorded fleet placements and host-routing dispatches against the registry at each decision.
  // Incomplete inputs cannot establish a zero.
  let retiredHostSelections: number | null = null;
  try {
    const worldRaw = readFileSync(worldFile, 'utf8');
    const placementsRaw = readFileSync(join(dir, 'events.jsonl'), 'utf8');
    const dispatchRaw = readFileSync(hostDispatchLedgerPath(root), 'utf8');
    if ([worldRaw, placementsRaw, dispatchRaw].some(raw => raw && !raw.endsWith('\n'))) throw Error('incomplete ledger');
    for (const line of worldRaw.split('\n')) if (line.trim()) JSON.parse(line);
    const world = parseResourceLedgerEvents(worldRaw);
    // The general ledger parser skips future event types. They may change host state, so this KPI cannot safely infer zero from an incomplete interpretation.
    if (world.length !== worldRaw.split(/\r?\n/u).filter(line => line.length > 0).length) throw Error('unrecognized resource ledger event');
    const hostKey = (host: string) => host.slice(host.lastIndexOf('@') + 1).toLowerCase();
    const statesAt = (at: number): Map<string, boolean> => {
      if (!Number.isFinite(at) || at > now) throw Error('invalid decision time');
      const actors = foldWorld(world.filter(e => Number.isFinite(Date.parse(e.at)) && Date.parse(e.at) <= at), new Date(at)).actors;
      const states = new Map<string, boolean>();
      for (const actor of actors) {
        if (actor.kind !== 'host' && actor.kind !== 'vm') continue;
        const state = actor.meta.registryState;
        if (state !== 'active' && state !== 'retired' && state !== 'removed') continue;
        const host = hostKey(actor.host ?? actor.id.replace(/^(host|vm):/u, ''));
        states.set(host, states.get(host) === true || state !== 'active');
      }
      return states;
    };
    if (!statesAt(now).size) throw Error('empty registry');
    let count = 0;
    const batches = new Map<string, { host: string; at: number }>();
    const placements: Array<{ host: string; at: number }> = [];
    for (const line of placementsRaw.split('\n')) {
      if (!line.trim()) continue;
      const row = JSON.parse(line);
      if (!row || typeof row !== 'object') throw Error('invalid event');
      if (row.kind !== 'placed') continue;
      const at = typeof row.ts === 'string' ? Date.parse(row.ts) : NaN;
      const states = statesAt(at);
      if (typeof row.host !== 'string' || !row.host || !states.has(hostKey(row.host))) throw Error('unknown host');
      if (row.batch === undefined) { placements.push({ host: row.host, at }); continue; }
      if (typeof row.batch !== 'string' || !row.batch.trim()) throw Error('invalid batch');
      const prior = batches.get(row.batch);
      if (prior && hostKey(prior.host) !== hostKey(row.host)) throw Error('conflicting batch host');
      if (!prior || at < prior.at) batches.set(row.batch, { host: row.host, at });
    }
    for (const row of [...placements, ...batches.values()]) {
      if (statesAt(row.at).get(hostKey(row.host))) count++;
    }
    for (const line of dispatchRaw.split('\n')) {
      if (!line.trim()) continue;
      const row = JSON.parse(line);
      if (!row || typeof row !== 'object' || !Number.isFinite(row.at) || typeof row.purpose !== 'string' || !row.purpose || typeof row.host !== 'string' || !row.host) throw Error('invalid dispatch');
      const states = statesAt(row.at);
      if (!states.has(hostKey(row.host))) throw Error('unknown host');
      if (states.get(hostKey(row.host))) count++;
    }
    retiredHostSelections = count;
  } catch { /* unknown is not zero */ }
  const retiredHostSelectionsTarget = 0;
  const rosterRaw = read<{ ts?: string; vms?: OnDemandVm[] }>(rosterFile);
  const rosterFresh = !!rosterRaw && fresh(Date.parse(rosterRaw.ts ?? ''));
  if (worldExists || rosterFresh) {
    let worldEvents: ResourceLedgerEvent[] | null = [];
    if (worldExists) {
      try {
        const raw = readFileSync(worldFile, 'utf8');
        for (const line of raw.split('\n')) {
          if (line.trim()) JSON.parse(line);
        }
        worldEvents = parseResourceLedgerEvents(raw);
      } catch {
        worldEvents = null;
      }
    }
    if (worldEvents !== null) {
      if (worldExists) {
        const retiredSelections = countRetiredHostSelections(worldEvents);
        retiredHostSelectionCount = retiredSelections.count;
        retiredHostSelectionHosts = retiredSelections.hosts;
      }
      const findings = inspectAlwaysOnDemand(worldEvents, rosterRaw, fleet, now, value(root, 'max_age_min'));
      const since = now - longHours * hour;
      let totalHours = 0;
      const hosts: string[] = [];
      for (const f of findings) {
        if (f.keep) continue;
        hosts.push(f.host);
        const start = f.firstSeenMs !== null && Number.isFinite(f.firstSeenMs) ? Math.max(since, f.firstSeenMs) : now;
        totalHours += Math.max(0, (now - start) / hour);
      }
      unjustifiedOnDemandHours = Math.round(totalHours * 10_000) / 10_000;
      unjustifiedOnDemandHosts = hosts.sort();
    }
  }

  const checks = [
    { key:'fleet-spot-starved', active: backlog === null || !currentSpot ? null : backlog > value(root,'backlog_n') && ready < value(root,'ready_m') },
    { key:'fleet-spot-advised-idle', active: advisedIdle === null ? null : advisedIdle.length > value(root,'advised_idle_n') },
    { key:'fleet-spot-idle', active: backlog === null || idleRatio === null ? null : backlog === 0 && idleRatio*100 > value(root,'idle_pct') },
  ].map(c => ({ ...c, owner: loadLiaisonMap()?.events.find(e => e.match.test(c.key + ':'))?.owner ?? null }));
  return {
    at: now, backlog, ready: currentSpot ? ready : null, activeSpots, busySpots, parkingSpots,
    idleRatio, activeUtilization, spotDailyUtilization, idleOverLimitCount,
    unjustifiedOnDemandHours, unjustifiedOnDemandHosts,
    retiredHostSelectionCount, retiredHostSelectionTarget, retiredHostSelectionHosts,
    retiredHostSelections, retiredHostSelectionsTarget, advisedIdle, rows, checks,
  };
}
export type JointKpi = ReturnType<typeof jointKpi>;
export function formatJointKpi(k: JointKpi) {
  const n = (v: unknown): string => v == null ? '?' : typeof v === 'number' ? String(Math.round(v*1000)/1000) : typeof v === 'string' ? v : JSON.stringify(v);
  return ['Fleet + spot', 'window | placed | harvested goals | usable PR/ended goals | canary pass ratio | work kinds | provider/state | ready ratio | jobs/spot | fleet-idle spot-h | evictions/lost jobs | cold p50 sec | $/h | $/harvest',
    ...k.rows.map(r => [r.hours+'h',r.placed,r.harvested,r.endedGoals === null ? 'unmeasured' : `${n(r.usablePrGoals)}/${r.endedGoals} (${r.endedGoals ? n(r.usablePrRatio) : 'none ended'})`,r.canary,r.workKinds,r.spots,r.readyRatio,r.busyRatio,r.idleSpotHours,`${n(r.evictions)}/${n(r.lostJobs)}`,r.coldStartP50Sec,r.usdPerHour,r.costPerHarvestedGoal].map(n).join(' | ')),
    `recorded host selections on retired or removed hosts: ${n(k.retiredHostSelections)} (target ${k.retiredHostSelectionsTarget})`,
    `idle after the cloud's advice: ${k.advisedIdle === null ? '?' : [k.advisedIdle.length,...k.advisedIdle].join(' ')}`,
    `retired host selections: ${k.retiredHostSelectionCount === null ? '?' : `${k.retiredHostSelectionCount} (target ${k.retiredHostSelectionTarget})`}`,
    ...k.checks.map(c => `${c.key}: ${c.active === null ? 'UNKNOWN' : c.active ? 'ALARM' : 'clear'} owner=${c.owner ?? '?'} backlog=${k.backlog ?? '?'} ready=${k.ready ?? '?'} idle=${n(k.idleRatio)}`)].join('\n');
}
/** Guardian owns transitions; durable owner inbox keys make retries idempotent across a crash. */
export function publishJointAlarms(root: string, k: JointKpi) {
  const dir = join(root,'fleet-spot-kpi'); mkdirSync(dir,{recursive:true});
  const release = acquireLockSync(join(dir,'.lock'),{breakDeadHolder:true});
  try {
    writeJsonAtomic(join(dir, 'status.json'), k);
    const file = join(dir,'alarms.json'), states = read<Record<string,{active:boolean;generation:number}>>(file) ?? {};
    for (const c of k.checks) {
      if (c.active === null || !c.owner || c.active === (states[c.key]?.active ?? false)) continue;
      const generation = (states[c.key]?.generation ?? 0)+1;
      const transition = { ...c, generation, at:k.at };
      const posted = busPost(root,{from:c.owner,owner:c.owner,type:'status',key:`${c.key}:${generation}`,
        body:`${c.key}: ${c.active ? 'ALARM' : 'cleared'}; backlog=${k.backlog}, ready=${k.ready}, idle=${k.idleRatio}, advised idle=${k.advisedIdle?.length ?? '?'}. ${c.active ? 'Reconcile fleet demand and spot supply.' : 'Mismatch resolved.'}`,
        refs:['fleet-spot-kpi/alarms.json']},{space:c.owner,now:k.at});
      if (posted.kind !== 'posted' && posted.kind !== 'duplicate') throw Error('Joint KPI owner notification failed');
      appendFileSync(join(dir,'events.jsonl'),JSON.stringify(transition)+'\n');
      states[c.key] = {active:c.active,generation}; writeJsonAtomic(file,states);
    }
  } finally { release(); }
}
