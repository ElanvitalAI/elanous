import { causeSignature } from '../incident/read-failure.js';
import { failureRetro } from './retro.js';
import { failures, type Failure } from './index.js';
import { opsNumber } from '../ops-values/reader.js';
const minute = 60_000, hour = 60 * minute;
function p50(values: number[]) {
  return values.sort((a, b) => a - b)[Math.ceil(values.length / 2) - 1] ?? null;
}
// Group across targets for diagnosis only. Each receipt still owns its repair and closure.
function failureClusters(open: Failure[]) {
  const groups = new Map<string, {
    kind: Failure['kind']; signature: string; source: 'reported' | 'derived';
    open: number; reports: number; sampleId: string;
  }>();
  for (const row of open) {
    const reported = row.signature?.trim();
    const source: 'reported' | 'derived' = reported ? 'reported' : 'derived';
    const signature = reported || causeSignature(row.line);
    const key = JSON.stringify([row.kind, source, signature]);
    const group = groups.get(key) ?? {
      kind: row.kind, source, signature, open: 0, reports: 0, sampleId: row.id,
    };
    group.open++;
    group.reports += row.count;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.open - a.open || b.reports - a.reports
    || a.sampleId.localeCompare(b.sampleId));
}

export function failureNumbers(root: string, now: number) {
  const rows = failures(root).filter(r => r.submitted <= now && r.verdict !== 'SUPPRESSED');
  const active = rows.filter(r => r.closed === undefined || r.closed > now);
  const clusters = failureClusters(active);
  const top = clusters[0];
  const clusterLine = top
    ? `failure cluster · ${top.kind} · ${top.source} ${JSON.stringify(top.signature)} · open ${top.open} · reports ${top.reports} · sample ${top.sampleId}`
    : 'failure cluster · none';
  const ages = active.map(r => now - r.submitted);
  const oldest = Math.floor(ages.reduce((max, age) => Math.max(max, age), 0) / minute);
  const closed = rows.filter(r => r.closed !== undefined && r.closed <= now && now - r.closed < hour).length;
  const reports = rows.reduce((sum, r) => sum + r.count, 0);
  const latency = (field: 'routed' | 'closed') => p50(rows.flatMap(r => {
    const at = r[field];
    return at === undefined || at > now ? [] : [(at - r.submitted) / minute];
  }));
  const worst = (field: 'quick' | 'launched') => rows.reduce<number | null>((max, r) => {
    if (field === 'quick' ? !r.door : !r.verdict || r.verdict === 'QUICK') return max;
    return Math.max(max ?? 0, (Math.min(now, r[field] ?? r.closed ?? now) - r.submitted) / minute);
  }, null);
  const metrics = {
    failure_quick_min: worst('quick'),
    failure_structural_min: worst('launched'),
    failure_route_p50_min: latency('routed'),
    failure_close_p50_min: latency('closed'),
    failure_open_over_4h: ages.filter(age => age > 4 * hour).length,
    failure_duplicate_merge_rate: reports ? (reports - rows.length) / reports : null,
  };
  const targets = Object.fromEntries(Object.keys(metrics).map(k => [k, opsNumber('failure-inbox.yaml#' + k, root)]));
  const closeP50 = metrics.failure_close_p50_min;
  const closeTarget = targets.failure_close_p50_min;
  const closeState = closeP50 === null ? 'unmeasured' : closeP50 <= closeTarget ? 'met' : 'breached';
  const kpiLine = `failure_close_p50_min · ${closeP50 ?? 'unmeasured'} · target <= ${closeTarget} min · ${closeState}`;
  const retro = failureRetro(rows, root, now);
  return { ...metrics, retro, targets, clusters, open: ages.length, oldestMin: oldest, closedPerHour: closed,
    line: `failures · open ${ages.length} · oldest ${oldest}m · closed/h ${closed}\n${kpiLine}\n${clusterLine}\n${retro.line}` };
}

/** Stable incident identity prevents a persistent breach from summoning every tick. */
export function failureOpenKpi(root: string, now: number) {
  const kpi = 'failure_open_over_4h';
  const target = opsNumber('failure-inbox.yaml#' + kpi, root);
  const subjects = failures(root).filter(r => r.submitted < now - 4 * hour &&
    (r.closed === undefined || r.closed > now)).map(r => r.id).sort();
  return { kpi, value: subjects.length, target, breached: subjects.length > target, subjects };
}
