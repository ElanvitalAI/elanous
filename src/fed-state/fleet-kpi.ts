import { readSubagentKpi, subagentKpiPath } from '../worker/subagent-kpi.js';

const HOUR = 3_600_000;
const HOURS = 24; // Contract: trailing 24-hour trend, in one-hour buckets.
/** Adapter port for CAPSULE-HARVEST-OUTCOME-ROW / CAPSULE-ISOLATION-LADDER.
 * One terminal job per id; costs include failed jobs. Undefined evidence is never zero.
 * The existing subagent ledger supplies completions only until those producers land. */
export interface FleetJob {
  id: string;
  at: number;
  subagent?: boolean;
  usable?: boolean;
  memoryGbHours?: number;
  diskGbHours?: number;
  promoted?: boolean;
  overIsolated?: boolean;
}
export interface FleetEvidence {
  jobs: readonly FleetJob[];
  /** True only when the producer observes ALL jobs, including non-subagents. */
  allJobs: boolean;
  unavailable?: string;
}
export function readFleetEvidence(root: string): FleetEvidence {
  try {
    return {
      jobs: readSubagentKpi(subagentKpiPath(root)).filter(r => r.ev === 'end').map(r => ({
        id: JSON.stringify([r.session, r.taskId]), at: r.at,
        // A successful end is observable, but is not yet a verified usable artifact.
      })),
      allJobs: false,
      unavailable: 'needs CAPSULE-HARVEST-OUTCOME-ROW and CAPSULE-ISOLATION-LADDER telemetry',
    };
  } catch { return { jobs: [], allJobs: false, unavailable: 'Subagent ledger unreadable; restore ledger access.' }; }
}
const validCost = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
function metrics(jobs: readonly FleetJob[], allJobs: boolean) {
  const count = jobs.length;
  const usable = count && jobs.every(r => typeof r.usable === 'boolean') ? jobs.filter(r => r.usable).length : null;
  const efficiency = (key: 'memoryGbHours' | 'diskGbHours') => {
    if (usable === null || !jobs.every(r => validCost(r[key]))) return null;
    const cost = jobs.reduce((sum, r) => sum + r[key]!, 0);
    return cost > 0 ? usable / cost : null;
  };
  const rate = (key: 'subagent' | 'promoted' | 'overIsolated') => count && jobs.every(r => typeof r[key] === 'boolean')
    ? jobs.filter(r => r[key]).length / count : null;
  return { jobs: count, usableOutputs: usable, usablePerMemoryGbHour: efficiency('memoryGbHours'),
    usablePerDiskGbHour: efficiency('diskGbHours'), subagentShare: allJobs ? rate('subagent') : null,
    promotionRate: rate('promoted'), overIsolationRate: rate('overIsolated') };
}
export function fleetKpi(evidence: FleetEvidence, now: number) {
  const start = now - HOURS * HOUR;
  const unique = new Map<string, FleetJob>();
  // A repeat terminal notification cannot improve output or dilute the denominator.
  for (const row of [...evidence.jobs].sort((a, b) => a.at - b.at)) {
    if (row.id && Number.isFinite(row.at) && row.at >= start && row.at < now && !unique.has(row.id)) unique.set(row.id, row);
  }
  const jobs = [...unique.values()];
  const trend = Array.from({ length: HOURS }, (_, i) => {
    const from = start + i * HOUR, to = from + HOUR;
    const bucket = jobs.filter(r => r.at >= from && r.at < to);
    return { from: new Date(from).toISOString(), to: new Date(to).toISOString(),
      // No event is not proof of zero work: the current producer has no coverage heartbeat.
      status: bucket.length ? 'observed' : 'gap', ...metrics(bucket, evidence.allJobs) };
  });
  return { section: 'fleet', from: new Date(start).toISOString(), to: new Date(now).toISOString(),
    ...metrics(jobs, evidence.allJobs), trend,
    hint: !jobs.length ? 'No fleet samples in the last 24h. Check the subagent outcome producer and ledger access.' : null,
    unavailable: evidence.unavailable ?? null };
}
export function formatFleetKpi(k: ReturnType<typeof fleetKpi>): string {
  const value = (v: number | null) => v === null ? 'UNMEASURED' : String(Math.round(v * 10000) / 10000);
  const lines = (r: ReturnType<typeof metrics>) => `jobs=${r.jobs} usable=${value(r.usableOutputs)} memory-output/GBh=${value(r.usablePerMemoryGbHour)} disk-output/GBh=${value(r.usablePerDiskGbHour)} subagent-share=${value(r.subagentShare)} promotion-rate=${value(r.promotionRate)} over-isolation-rate=${value(r.overIsolationRate)}`;
  return [`Fleet KPI ${k.from} → ${k.to} (24h)`, lines(k), ...(k.hint ? [k.hint] : []),
    ...(k.unavailable ? [k.unavailable] : []), '24h trend (hourly; missing evidence = gap)',
    ...k.trend.map(r => `${r.from} ${r.status === 'gap' ? 'GAP' : lines(r)}`)].join('\n');
}
