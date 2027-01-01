import type { ResourceLedgerEvent } from '../resource-ledger/resource-ledger.js';
import type { FixedVmCost } from '../resource-ledger/world-ledger-events.js';
import { kstDay } from './vm-roster.js';

export interface FixedHost {
  meta: Record<string, unknown>;
  createdAt: string;
  inactive: boolean;
}

/** Fold cost transitions under the same ledger lock as the daily review. A retry writes no duplicate. */
export function fixedBudget(events: readonly ResourceLedgerEvent[], hosts: Map<string, FixedHost>,
  roster: Map<string, { status: string; type?: string; hourlyUsd: number | null }>,
  rates: Record<string, number>, sampled: Map<string, number>, now: Date, by: string,
  rosterAsOf?: { fresh: boolean; at: string | null }) {
  const rosterFresh = rosterAsOf?.fresh !== false;
  const at = now.toISOString();
  const accrueUntil = !rosterFresh && rosterAsOf?.at && Date.parse(rosterAsOf.at) <= +now ? rosterAsOf.at : at;
  const start = Date.parse(kstDay(now).slice(0, 7) + '-01T00:00:00+09:00');
  const prior = new Map<string, FixedVmCost>();
  const unresolved: Array<{ host: string; since: string; until: string; instanceType: string | null; open: boolean }> = [];
  const accrued = new Map<string, number>();
  const rows: FixedVmCost[] = [];
  const active = new Set<string>();
  const breaches: string[] = [];
  const guessed: Array<{ host: string; since: string; until: string }> = [];   // time a server ran at a price nobody knows
  const known: number[] = [];
  let fixedHourlyUsd = 0, unpriced = 0;
  const hourly = new Map<string, number>();   // the same sum by server
  function rateOf(host: string, instanceType: string | null, period: 'current' | 'ended'): number | null {
    const vm = roster.get(host);
    const type = instanceType ?? vm?.type ?? null;
    // A reused hostname is not evidence of the ended VM's price.
    const price = period === 'ended'
      ? instanceType && (rates[instanceType] ?? (vm?.type === instanceType ? vm.hourlyUsd : null))
      : vm?.hourlyUsd || (type && rates[type]);
    return typeof price === 'number' && Number.isFinite(price) && price > 0 ? price : null;
  }
  function accrue(row: FixedVmCost, until: string) {
    if (row.hourlyUsd === null || Date.parse(until) <= start) return;
    const ms = Math.max(0, Date.parse(until) - Math.max(start, Date.parse(row.since)));
    accrued.set(row.host, (accrued.get(row.host) ?? 0) + row.hourlyUsd * ms / 3_600_000);
  }
  for (const e of events) {
    if (e.event !== 'guardian-fixed-vm') continue;
    const prev = prior.get(e.host);
    if (prev) {
      if (prev.hourlyUsd !== null) accrue(prev, e.since);
      else if (prev.decision === 'unknown-cost-breach' && e.decision === 'end') {
        unresolved.push({ host: prev.host, since: prev.since, until: e.since, instanceType: prev.instanceType, open: false });
      }
    }
    prior.set(e.host, e);
    if (e.hourlyUsd !== null) known.push(e.hourlyUsd);
  }
  for (const [host, { meta, createdAt, inactive }] of hosts) {
    const tags = Array.isArray(meta.tags) ? meta.tags.filter((t): t is string => typeof t === 'string') : [];
    const vm = roster.get(host);
    if (inactive || tags.includes('billing:spot') || tags.includes('billing:owned')
      || ['stopped', 'deallocated', 'terminated', 'deleted'].includes(String(vm?.status ?? meta.status))) continue;
    if (!tags.some(t => /^billing:(fixed|on-?demand)$/.test(t))
      && ![meta.billing, meta.market].some(v => ['fixed', 'on-demand', 'ondemand'].includes(String(v)))) continue;
    const prev = prior.get(host);
    if (!rosterFresh && !vm && prev?.decision === 'end') continue;
    active.add(host);
    const type = vm?.type || meta.instanceType || meta.machineType || meta.type
      || tags.find(t => t.startsWith('instance-type:'))?.slice('instance-type:'.length);
    const instanceType = typeof type === 'string' ? type : null;
    const hourlyUsd = rateOf(host, instanceType, 'current');
    // Only a server the roster never samples is charged from its registration. A standby that is switched on was off until now, and its
    // earlier hours are in the samples: charging it from registration would add weeks it never ran. A corrected price covers a breach.
    const since = !prev ? vm ? at : createdAt : prev.decision === 'unknown-cost-breach' ? prev.since : at;
    if (hourlyUsd === null) {
      breaches.push(host);
      unpriced++;
      guessed.push({ host, since, until: accrueUntil });
    } else if (rosterFresh || !prev || prev.decision !== 'end') { fixedHourlyUsd += hourlyUsd; hourly.set(host, hourlyUsd); known.push(hourlyUsd); }
    if (prev && prev.decision !== 'end' && prev.hourlyUsd === hourlyUsd && prev.instanceType === instanceType) continue;
    // A stale roster keeps the last status. It must not open a new priced or unpriced interval.
    if (!rosterFresh) continue;
    rows.push({ event: 'guardian-fixed-vm', at, by, host, since, instanceType, hourlyUsd,
      decision: hourlyUsd === null ? 'unknown-cost-breach' : 'adopt' });
  }
  for (const prev of prior.values()) {
    accrue(prev, prev.decision === 'end' ? at : accrueUntil);
    if (!active.has(prev.host) && prev.decision !== 'end') {
      // Ending an unpriced interval does not price it. Keep the current month unknown until a rate exists.
      if (prev.decision === 'unknown-cost-breach' && prev.hourlyUsd === null)
        unresolved.push({ host: prev.host, since: prev.since, until: at, instanceType: prev.instanceType, open: true });
      rows.push({ ...prev, at, by, since: at, decision: 'end', hourlyUsd: null });
    }
  }
  for (const u of unresolved) {
    const hourlyUsd = rateOf(u.host, u.instanceType, 'ended');
    if (hourlyUsd !== null) {
      accrue({ event: 'guardian-fixed-vm', at, by, host: u.host, since: u.since, instanceType: u.instanceType, decision: 'adopt', hourlyUsd }, u.until);
    } else if (u.open || Date.parse(u.until) > start) {
      breaches.push(u.host);
      guessed.push(u);
    }
  }
  // An unknown price is counted at the dearest fixed server we know, so one missing row never stops buying and the cap still holds.
  // It stays unknown in the ledger, and the true price replaces it, also for the time already gone.
  const dearest = known.length ? Math.max(...known) : Math.max(0, ...Object.values(rates).filter(n => Number.isFinite(n)));
  const fixedGuessUsd = breaches.length && dearest > 0 ? dearest : null;
  if (fixedGuessUsd !== null) {
    fixedHourlyUsd += unpriced * fixedGuessUsd;
    for (const host of active) if (!hourly.has(host)) hourly.set(host, fixedGuessUsd);
    for (const g of guessed) accrue({ event: 'guardian-fixed-vm', at, by, host: g.host, since: g.since, instanceType: null, decision: 'adopt', hourlyUsd: fixedGuessUsd }, g.until);
  }
  for (const row of rows) accrue(row, at);
  let fixedMonthUsd = 0;
  let missingUsd = 0;
  for (const host of new Set([...accrued.keys(), ...active])) {
    const samples = sampled.get(host) ?? 0;
    const cost = Math.max(samples, accrued.get(host) ?? 0);
    fixedMonthUsd += cost;
    missingUsd += cost - samples;
  }
  return { rows, active, hourly, missingUsd, facts: { fixedHourlyUsd, fixedMonthUsd, fixedCostBreaches: [...new Set(breaches)], fixedGuessUsd } };
}
