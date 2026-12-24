// CLI-only projection. Never turn a missing stream, denominator or truncated window into a healthy zero.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { median, MINUTE_MS as min, displayRound } from '../kit/kpi/index.js';
import { capabilityView } from '../kit/host-readiness/capability.js';
import { liveReadinessGate, readinessRowOf } from '../kit/host-readiness/index.js';
import { resourceFacts } from '../kit/resource-facts/facts.js';
import { billingTier } from '../kit/resource-facts/spot-fact.js';
import { activeHostSlots } from '../kit/stage-slots/live.js';
import { capabilityKpiPolicy, launchBundle, readCapabilityDemand } from '../kit/stage-capacity/capability-demand.js';
import { tailSince } from '../kit/stage-capacity/live.js';
import { rowsWithMoved } from '../resource-ledger/compact.js';
import { readRoomLedgerView } from '../resource-ledger/room-view.js';
import { latestSlotCapacityPolicy, resourceLedgerPath, slotLeaseRecords } from '../resource-ledger/resource-ledger.js';
import { leasesPath, loadLeasesStrict, resRoot } from '../res-graphs/burst.js';
import { loadServices, servicesPath, serviceSpendRows } from '../res-graphs/service-host.js';
import { loadVmLeases, vmLeasesPath, vmSpendRows } from '../res-graphs/vm-lease.js';
import { monthSpend, readResBudget } from '../res-graphs/spend.js';

type Row = Record<string, unknown>;
const at = (r: Row) => typeof r.at === 'number' ? r.at : Date.parse(String(r.at ?? r.ts));
const ratio = (n: number, d: number) => d > 0 && Number.isFinite(n) ? n / d : null;

export function capabilityKpi(root: string, seatState: string, start: number, now: number) {
  const res = resRoot(seatState), date = new Date(now);
  const ledger = process.env.RESOURCE_FACTS_LEDGER?.trim() || resourceLedgerPath(root);

  const warnings: string[] = [];
  function read<T>(name: string, fn: () => T): T | null {
    try { return fn(); } catch { warnings.push(name); return null; }
  }
  const policy = read('capability policy', capabilityKpiPolicy);
  const hitWindow = policy ? policy.hit * min : NaN;
  function windowRows(file: string, since = start) {
    if (!policy) return null;
    const tail = read(file, () => tailSince(file, policy.bytes, since));
    if (tail && !tail.covers) warnings.push('incomplete ' + file.slice(file.lastIndexOf('/') + 1));
    if (!tail?.covers) return null;
    return tail.rows.filter(r => at(r) >= since && at(r) <= now);
  }
  const facts = read('host registry', () => resourceFacts({ ledgerPath: ledger, now: date, fresh: true }));
  const active = facts?.hosts.filter(h => h.source === 'ledger') ?? [];
  const hosts = new Map([...active, ...(facts?.retiredHosts ?? [])].map(h => [h.host, h]));
  const demand = read('demand', () => readCapabilityDemand(root, now));
  const fill = read('slots', () => {
    if (!policy || !hosts.size || !demand) return null;
    const { slotEvents } = readRoomLedgerView(ledger);
    const used = activeHostSlots(slotEvents, slotLeaseRecords, now);
    const supply = new Map<string, number>();
    for (const h of active) {
      if (h.registryHealth !== 'ready' || h.hq || h.health === 'reserved' || h.health === 'unhealthy' || (h.paid && !h.paidApproved)) continue;
      const cap = latestSlotCapacityPolicy(slotEvents, 'host', h.host)?.capacity ?? h.ncpu;
      for (const b of capabilityView(h, now).bundles) {
        const room = cap == null ? NaN : Math.max(0, cap - (used.get(h.host) ?? 0));
        supply.set(b, (supply.get(b) ?? 0) + room);
      }
    }
    return Object.fromEntries(Object.entries(demand.bundles).map(([b, d]) => {
      const needed = d['15m'];
      return [b, ratio(Math.min(needed, (supply.get(b) ?? 0) * policy.horizon), needed)];
    }));
  });

  const desk = windowRows(join(root, 'gate-desk', 'events.jsonl'));
  const placements = desk?.filter(r => r.ev === 'placement' && r.chosen);
  const measured = placements?.filter(r => typeof r.bundleReady === 'boolean') ?? [];
  const choices = placements?.filter(r => typeof r.localAvailable === 'boolean' && Array.isArray(r.top) && r.top[0]?.host === r.chosen) ?? [];
  const spot = windowRows(join(res, 'spot-workers', 'events.jsonl'));
  const requests = new Map<string, number>(), hits = new Set<string>();
  let idle: number | null = null;
  const launches = new Map<string, { at: number; bundle: string }>();
  for (const r of spot ?? []) {
    if (r.kind === 'launch' && r.market === 'spot') {
      const bundle = launchBundle(String(r.stage));
      if (bundle) launches.set(String(r.host), { at: at(r), bundle });
    }
    if (r.kind !== 'warm-pool' || !Array.isArray(r.requests) || typeof r.demandAt !== 'number' || r.demandAt > at(r)) continue;
    if (typeof r.idleMinutes === 'number' && typeof r.spotMinutes === 'number' && r.idleMinutes >= 0 && r.idleMinutes <= r.spotMinutes)
      idle = ratio(r.idleMinutes, r.spotMinutes);
    for (const id of r.requests) {
      if (typeof id !== 'string' || r.demandAt < start) continue;
      if (!requests.has(id)) requests.set(id, r.demandAt);
      if (r.hits && Object.hasOwn(r.hits, id) && at(r) - requests.get(id)! <= hitWindow) hits.add(id);
    }
  }
  const decided = [...requests].filter(([id, t]) => hits.has(id) || t + hitWindow <= now);
  const machine = windowRows(join(root, 'machine-lifecycle', 'ledger.jsonl'));
  const retire = machine?.filter(r => r.step === 'registry' && r.outcome === 'ok') ?? [];
  const actions = policy && machine ? machine.filter(r => r.step === 'grow' && r.outcome !== 'no-door')
    .map(r => ({ host: r.old, capability: 'disk', at: at(r), eta: policy.diskEta })) : [];
  for (const r of windowRows(join(root, 'heal-actions.jsonl')) ?? []) {
    if (typeof r.host === 'string' && typeof r.capability === 'string' && typeof r.eta_min === 'number' && r.eta_min > 0)
      actions.push({ host: r.host, capability: r.capability, at: at(r), eta: r.eta_min });
  }
  const gaps = new Map<string, number>(), ages: number[] = [], cold: number[] = [];
  const resolved = new Set<typeof actions[number]>();
  // LEDGER-MEASURES-TWO-HOURS: repeated host measurements leave the live ledger after some hours; the window is those that left and those that stay.
  // Read whole, not from the end: the last 16 MB of this file are a few hours, so a day was never measured (12-24). A row seen twice counts once below.
  const seen = read('host measurements', () => existsSync(ledger) ? rowsWithMoved(ledger, start, '"loop:heal/readiness"').filter(r => at(r) <= now) : null);
  // KPI-READS-POLICY-ONCE: the sweep writes every few minutes. An hour with no measurement (a ledger that begins inside the window, a lost archive) is a
  // part of the window nobody saw, so its numbers are unknown, not small.
  const times = [start, ...(seen ?? []).map(at), now];
  const history = times.every((t, i) => !i || t - times[i - 1]! <= 60 * min) ? seen : null;
  if (seen && !history) warnings.push('host measurements missing for part of the window');
  // One contract for the whole window: asked per measurement it read four policy files again for each past minute (10 of the 12 CPU seconds, 12-24).
  const { contract } = liveReadinessGate(now);
  for (const r of history ?? []) {
    if (r.event !== 'world-actor' || r.by !== 'loop:heal/readiness' || r.checkpointCreatedAt) continue;
    const actor = r.actor as { host?: string; mode?: string; meta?: Row };
    const h = actor?.host && hosts.get(actor.host);
    const readiness = readinessRowOf(actor?.meta?.readiness);
    if (!h || actor.mode !== 'owner' || !readiness || !actor.meta?.capability) continue;
    const t = Date.parse(readiness.at);
    if (!(t >= start && t <= now)) continue;
    const v = capabilityView({ roles: [], tags: h.tags, paid: h.paid, preemptible: h.preemptible,
      readiness, capability: actor.meta.capability }, t, contract);
    const launch = launches.get(h.host);
    if (launch && t >= launch.at && v.bundles.includes(launch.bundle)) {
      cold.push((t - launch.at) / min);
      launches.delete(h.host);
    }
    for (const [id, m] of Object.entries(v.meta.capability)) {
      const key = h.host + '/' + id;
      if (!m.fresh) continue;
      if (!m.ok) { if (!gaps.has(key)) gaps.set(key, t); continue; }
      if (!v.capabilities.includes(id)) continue;
      const since = gaps.get(key);
      if (since != null && t >= since) { ages.push((t - since) / min); gaps.delete(key); }
      for (const a of actions) if (a.host === h.host && a.capability === id && t >= a.at && t <= a.at + 2 * a.eta * min) resolved.add(a);
    }
  }
  const closed = actions.filter(a => resolved.has(a) || a.at + 2 * a.eta * min <= now);
  const leases = read('leases', () => existsSync(leasesPath(res)) ? loadLeasesStrict(res) : null);
  let paid = 0, spotTime = 0;
  const busy = new Set<Row>();
  // A paid lease can already be closed while a placement is still running. A retry has its own attempt.
  const running = new Map<string, Row>();
  const overlap = (host: unknown, from: number, until: number) => {
    for (const r of retire) if (r.old === host && from <= at(r) && at(r) < until) busy.add(r);
  };
  for (const r of desk ?? []) {
    if (typeof r.key !== 'string') continue;
    const id = r.key + '/' + r.attempt;
    if (r.ev === 'launched') running.set(id, r);
    if (['done', 'failed', 'lost', 'cancelled'].includes(String(r.ev))) {
      const job = running.get(id);
      if (job) overlap(job.host, at(job), at(r));
      running.delete(id);
    }
  }
  for (const job of running.values()) overlap(job.host, at(job), now);
  for (const l of leases ?? []) {
    if (!l?.startedAt) continue;
    const from = Date.parse(l.startedAt);
    const until = Date.parse(l.stoppedAt ?? (['active', 'draining'].includes(l.state) ? date.toISOString() : l.endsAt ?? ''));
    overlap(l.host, from, until);
    const tier = billingTier(hosts.get(l.host)?.tags);
    if (tier !== 'spot' && tier !== 'fixed') continue;
    const duration = Math.max(0, Math.min(now, until) - Math.max(start, from));
    paid += duration;
    if (tier === 'spot') spotTime += duration;
  }
  const pace = read('spend', () => {
    if (leases === null && existsSync(leasesPath(res))) return null;
    if (!leases && !existsSync(servicesPath(res)) && !existsSync(vmLeasesPath(res))) return null;
    const spend = monthSpend([...(leases ?? []), ...serviceSpendRows(loadServices(res)), ...vmSpendRows(loadVmLeases(res))],
      date, readResBudget(undefined, root));
    const days = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    return spend.capKrw ? spend.estKrw / (spend.capKrw * date.getUTCDate() / days) : null;
  });
  return { values: {
    cap_demand_fill_ratio: fill && Object.keys(fill).length ? fill : null,
    warm_pool_hit_ratio: ratio(hits.size, decided.length), warm_idle_share: idle,
    cap_gap_resolve_ratio: history ? ratio(resolved.size, closed.length) : null,
    cap_gap_age_p50_min: median(ages), cold_start_p50_min: median(cold),
    unready_admissions: measured.length ? measured.filter(r => !r.bundleReady).length : null,
    false_red_retire: busy.size || (leases && desk && retire.length ? 0 : null),
    spot_share_paid_hours: ratio(spotTime, paid), vm_spend_month_pace: pace,
    fixed_vm_count: hosts.size ? active.filter(h => billingTier(h.tags) === 'fixed').length : null,
    local_first_violations: choices.length ? choices.filter(r => r.localAvailable && Array.isArray(r.top) && r.top[0].costClass > 0).length : null,
  }, warnings };
}

export function capabilityLines(k: ReturnType<typeof capabilityKpi>) {
  const show = (v: number | null) => displayRound(v, 3) ?? 'UNMEASURED';
  return Object.entries(k.values).map(([key, v]) => key + ': ' + (v && typeof v === 'object'
    ? Object.entries(v).map(([b, n]) => b + '=' + show(n)).join(' ') : show(v)))
    .concat(k.warnings.length ? ['Unavailable capability sources: ' + k.warnings.join(', ')] : []);
}
