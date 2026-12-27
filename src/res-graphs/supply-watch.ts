import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { opsNumber } from '../kit/ops-values/reader.js';
import { valuePolicy } from '../kit/resource-facts/supply-value.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import type { SpotDeps, SpotFleet } from './spot-workers.js';
import { bundle, ready } from './supply-value.js';

const hour = 3_600_000;
type Work = { desk: Record<string, number> | null; placed: Record<string, number> | null };
type Sample = {
  at: number; band: number; measured: number; spotWork: number | null; fixedWork: number | null;
  fixed: number[]; hourly: number | null;
};
const ratio = (n: number, d: number) => d ? 100 * n / d : null;
const fmt = (n: number | null) => n == null ? 'unknown' : n.toFixed(2);

// Integrate the previous observation only up to the next measurement. Never bill an observation gap as verified time.
export function watchValue(d: SpotDeps, fleet: SpotFleet, hosts: readonly HostFact[], work: Work) {
  const root = d.machineScale!.stateRoot, at = +d.now, p = valuePolicy(root);
  const get = (key: string) => opsNumber('supply-value.yaml#' + key, root);
  const window = get('window_h'), gap = get('sample_gap_min') * 60_000;
  const dir = join(root, 'supply-value'), file = join(dir, 'samples.json');
  mkdirSync(dir, { recursive: true });
  const workers = fleet.workers.filter(w => w.instanceId && !w.endedAt);
  const paid = new Map(workers.map(w => [w.host, w.market]));
  const external = d.onDemandVms?.();
  for (const vm of external ?? []) {
    const fact = hosts.find(h => h.host === vm.host);
    if (vm.status === 'running' && !paid.has(vm.host) && !fact?.hq && !vm.protect)
      paid.set(vm.host, fact?.preemptible ? 'spot' : 'on-demand');
  }
  const fixed: number[] = [];
  let spotWork = 0, fixedWork = 0;
  const conflicts = new Set<string>();
  const locals = hosts.filter(h => !h.hq && !h.paid && h.roles.some(r => ready(h, r, at))).flatMap(h => {
    const age = at - Date.parse(h.loadAt ?? '');
    return h.ncpu && h.ncpu > 0 && h.load1 != null && h.load1 >= 0 && age >= 0 && age <= d.policy.launchWhen.maxFactAgeMin * 60_000
      ? [{ h, load: h.load1 / h.ncpu }] : [];
  });
  for (const [host, market] of paid) {
    const w = workers.find(row => row.host === host), b = w?.bridge;
    const units = (work.desk?.[host] ?? 0) + (work.placed?.[host] ?? 0);
    if (market === 'spot') spotWork += units;
    else {
      fixedWork += units;
      const source = hosts.find(h => h.host === b?.host);
      fixed.push(b && source && (!source.paid || source.preemptible) && !ready(source, b.role, at)
        && Date.parse(b.eta) > Date.parse(w!.launchedAt) && Date.parse(b.expiry) >= Date.parse(b.eta) ? Date.parse(b.expiry) : 0);
    }
    const roles = b ? [b.role] : w?.stage ? [bundle(w.stage)] : hosts.find(h => h.host === host)?.roles ?? ['gate'] as const;
    for (const { h, load } of locals) if (load < p.low && roles.some(r => h.roles.includes(r) && ready(h, r, at)))
      conflicts.add(h.host + ' idle while ' + host + ' runs');
  }
  if (conflicts.size) d.incident?.raise({ key: 'supply-order', owner: 'GUARDIAN', by: 'WATCH',
    coordinator: d.policy.incident.coordinator, severity: d.policy.incident.severity,
    detail: [...conflicts].join(', '), refs: ['graphs/policies/supply-value.yaml'] }, d.now);

  const rate = d.runRateUsd?.(), measured = work.desk && work.placed;
  const sample: Sample = { at, fixed, measured: locals.length, band: locals.filter(l => l.load >= p.low && l.load <= p.high).length,
    spotWork: measured ? spotWork : null, fixedWork: measured ? fixedWork : null,
    hourly: rate == null ? null : workers.reduce((sum, w) => sum + w.hourlyUsd, rate) };
  const prior: Sample[] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  const start = at - window * hour;
  const rows = [...prior.filter(r => r.at >= start - gap && r.at < at), sample];
  let band = 0, total = 0, spot = 0, nonlocal = 0, valid = 0, billed = 0, cost = 0, covered = 0;
  for (const [i, r] of rows.entries()) {
    const end = rows[i + 1]?.at;
    if (!end || end - r.at > gap || end <= start) continue;
    const from = Math.max(start, r.at), dt = end - from;
    band += r.band * dt;
    total += r.measured * dt;
    spot += (r.spotWork ?? 0) * dt;
    nonlocal += ((r.spotWork ?? 0) + (r.fixedWork ?? 0)) * dt;
    billed += r.fixed.length * dt;
    for (const expiry of r.fixed) valid += Math.max(0, Math.min(expiry, end) - from);
    if (r.hourly != null) { cost += r.hourly * dt / hour; covered += dt; }
  }
  const landed = covered === window * hour ? d.landed?.(window) : null;
  const kpi = { localPct: ratio(band, total), spotPct: ratio(spot, nonlocal), validPct: ratio(valid, billed),
    validHours: valid / hour, unjustifiedHours: (billed - valid) / hour, fixed: fixed.length, usdPerPr: landed ? cost / landed : null };
  const line = 'Supply ' + window + 'h · local in band ' + fmt(kpi.localPct) + '% (target ' + get('local_pct') +
    '%) · spot share ' + fmt(kpi.spotPct) + '% (target ' + get('spot_pct') + '%) · valid fixed ' + fmt(kpi.validPct) +
    '% (target ' + get('valid_pct') + '%) · unjustified ' + fmt(kpi.unjustifiedHours) + 'h (target ' + get('unjustified_hours') + 'h) · fixed ' + fixed.length + '/' +
    p.max + ' · USD/landed PR ' + fmt(kpi.usdPerPr);
  const tmp = file + '.' + process.pid;
  writeFileSync(tmp, JSON.stringify(rows));
  renameSync(tmp, file);
  appendFileSync(join(dir, 'watch.jsonl'), JSON.stringify({ at, kpi, line, conflicts: [...conflicts] }) + '\n');
  writeFileSync(tmp, JSON.stringify({ at, kpi, line }));
  renameSync(tmp, join(dir, 'latest.json'));
  return kpi;
}
