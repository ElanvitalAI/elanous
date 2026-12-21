import { failures } from './index.js';
import { opsNumber } from '../ops-values/reader.js';
const minute = 60_000, hour = 60 * minute;
function p50(values: number[]) {
  return values.sort((a, b) => a - b)[Math.ceil(values.length / 2) - 1] ?? null;
}
export function failureNumbers(root: string, now: number) {
  const rows = failures(root).filter(r => r.submitted <= now);
  const ages = rows.filter(r => r.closed === undefined || r.closed > now).map(r => now - r.submitted);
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
  return { ...metrics, targets, open: ages.length, oldestMin: oldest, closedPerHour: closed,
    line: `failures · open ${ages.length} · oldest ${oldest}m · closed/h ${closed}` };
}
