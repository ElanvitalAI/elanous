import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLargeJson } from '../kit/large-json.js';
import { readSubagentKpi, subagentKpiPath } from '../worker/subagent-kpi.js';
import {
  CAPSULE_LEVELS,
  readWorkspaceAnnotations,
  readWorkspaceDiskBytes,
  resolveDiskGbHours,
  resolveMemoryGbHours,
  type CapsuleOutcomeRow,
} from './capsule-output-kpi.js';

const HOUR = 3_600_000;
const HOURS = 24; // Contract: trailing 24-hour trend, in one-hour buckets.
const MIB_PER_GIB = 1024;
const USABLE_CLASSES = new Set(['pr', 'closed-with-evidence']);
const LEVEL_SET = new Set<string>(CAPSULE_LEVELS);
/** Adapter port for CAPSULE-HARVEST-OUTCOME-ROW / CAPSULE-ISOLATION-LADDER.
 * One terminal job per id; costs include failed jobs. Undefined evidence is never zero.
 * The existing subagent ledger supplies completions only until those producers land. */
export interface FleetJob {
  id: string;
  at: number;
  /** Completion-only rows from the legacy subagent ledger do not carry fleet measurements. */
  source?: 'fleet' | 'subagent';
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
type SchedulerSample = { body?: unknown; level?: unknown; escalated?: unknown; usedL3?: unknown; usable?: unknown; memoryMb?: unknown; hours?: unknown; diskGbHours?: unknown };
type SchedulerReceipt = { level?: unknown; escalated?: unknown; memoryMb?: unknown; hours?: unknown };
type LedgerBatch = { at?: unknown; finishedAt?: unknown; state?: unknown; executionPath?: unknown; outcomes?: unknown; scheduler?: unknown };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const validCost = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const validPos = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

export function readFleetEvidence(root: string): FleetEvidence {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  const ledgerPath = join(dir, 'ledger.json');
  if (existsSync(ledgerPath)) {
    let batches: Record<string, unknown>;
    try {
      const ledger = readLargeJson(ledgerPath) as unknown;
      if (!isObj(ledger) || !isObj(ledger.batches)) {
        return { jobs: [], allJobs: false, unavailable: 'Fleet ledger unreadable; restore ledger access.' };
      }
      batches = ledger.batches;
    } catch {
      return { jobs: [], allJobs: false, unavailable: 'Fleet ledger unreadable; restore ledger access.' };
    }
    let schedSamples: Record<string, SchedulerSample> = {};
    let schedError = false;
    const schedulerPath = join(dir, 'scheduler-ledger.json');
    if (existsSync(schedulerPath)) {
      try {
        const parsed = JSON.parse(readFileSync(schedulerPath, 'utf8')) as unknown;
        if (isObj(parsed) && isObj(parsed.samples)) schedSamples = parsed.samples as Record<string, SchedulerSample>;
        else schedError = true;
      } catch { schedError = true; }
    }
    const workspaceByGoal = readWorkspaceAnnotations(root);
    const needsDiskDb = [...workspaceByGoal.values()].some(v => typeof v.root === 'string' && v.root.length > 0);
    const diskBytesByPath = needsDiskDb ? readWorkspaceDiskBytes(root) : new Map<string, number>();
    const jobs: FleetJob[] = [];
    for (const [batchId, rawBatch] of Object.entries(batches)) {
      if (!isObj(rawBatch)) continue;
      const b = rawBatch as LedgerBatch;
      if (b.state === 'placed' && !b.finishedAt && !Array.isArray(b.outcomes)) continue;
      if (!Array.isArray(b.outcomes)) continue;
      const batchTs = Date.parse(typeof b.finishedAt === 'string' ? b.finishedAt : typeof b.at === 'string' ? b.at : '');
      const schedMap = isObj(b.scheduler) ? b.scheduler as Record<string, SchedulerReceipt> : undefined;
      for (const [idx, rawOutcome] of b.outcomes.entries()) {
        if (!isObj(rawOutcome)) continue;
        const o = rawOutcome as CapsuleOutcomeRow;
        const at = o.finishedAt || o.at ? Date.parse(o.finishedAt ?? o.at ?? '') : batchTs;
        if (!Number.isFinite(at)) continue;
        const goalId = typeof o.goal === 'string' && o.goal ? o.goal : null;
        const id = goalId ? `${batchId}/${goalId}` : `${batchId}#${idx}`;
        const sample = goalId ? schedSamples[id] : undefined;
        const receipt = goalId ? schedMap?.[goalId] : undefined;
        const rawBody = typeof o.body === 'string' ? o.body : typeof sample?.body === 'string' ? sample.body : typeof b.executionPath === 'string' ? b.executionPath : undefined;
        const trimmedBody = rawBody?.trim();
        const subagent = trimmedBody && trimmedBody.toLowerCase() !== 'unknown' ? trimmedBody === 'subagent' : undefined;
        const usable = typeof o.usableOutputs === 'number' && Number.isInteger(o.usableOutputs) && o.usableOutputs >= 0
          ? o.usableOutputs > 0
          : typeof o.class === 'string'
            ? USABLE_CLASSES.has(o.class)
            : typeof sample?.usable === 'string' ? sample.usable.length > 0 : undefined;
        const memoryGbHours = resolveMemoryGbHours(o)
          ?? (sample && validCost(sample.memoryMb) && validPos(sample.hours) ? (sample.memoryMb / MIB_PER_GIB) * sample.hours : null)
          ?? (receipt && validCost(receipt.memoryMb) && validPos(receipt.hours) ? (receipt.memoryMb / MIB_PER_GIB) * receipt.hours : null)
          ?? undefined;
        const diskGbHours = resolveDiskGbHours(o, workspaceByGoal, diskBytesByPath)
          ?? (sample && validCost(sample.diskGbHours) ? sample.diskGbHours : null)
          ?? undefined;
        const promoted = typeof receipt?.escalated === 'boolean' ? receipt.escalated
          : typeof sample?.escalated === 'boolean' ? sample.escalated : undefined;
        const rawLevel = o.level ?? receipt?.level ?? sample?.level ?? (goalId ? workspaceByGoal.get(goalId)?.level : undefined);
        const overIsolated = rawLevel === 'L3'
          ? (typeof sample?.usedL3 === 'boolean' ? !sample.usedL3 : undefined)
          : (typeof rawLevel === 'string' && LEVEL_SET.has(rawLevel) ? false : undefined);
        jobs.push({
          id, at,
          ...(subagent !== undefined ? { subagent } : {}),
          ...(usable !== undefined ? { usable } : {}),
          ...(memoryGbHours !== undefined ? { memoryGbHours } : {}),
          ...(diskGbHours !== undefined ? { diskGbHours } : {}),
          ...(promoted !== undefined ? { promoted } : {}),
          ...(overIsolated !== undefined ? { overIsolated } : {}),
        });
      }
    }
    try {
      jobs.push(...readSubagentKpi(subagentKpiPath(root)).filter(r => r.ev === 'end').map(r => ({
        id: JSON.stringify([r.session, r.taskId]), at: r.at, source: 'subagent' as const,
      })));
    } catch {
      return { jobs, allJobs: false, unavailable: 'Subagent ledger unreadable; restore ledger access.' };
    }
    return { jobs, allJobs: true, ...(schedError ? { unavailable: 'Scheduler ledger unreadable; restore ledger access.' } : {}) };
  }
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
function metrics(jobs: readonly FleetJob[], allJobs: boolean) {
  const count = jobs.length;
  // Completion-only subagent rows preserve fleet counts/trends but cannot dilute measured fleet KPIs.
  const measured = jobs.filter(r => r.source !== 'subagent');
  const measuredCount = measured.length;
  const usable = measuredCount > 0 && measured.every(r => typeof r.usable === 'boolean') ? measured.filter(r => r.usable).length : null;
  const efficiency = (key: 'memoryGbHours' | 'diskGbHours') => {
    if (usable === null || !measured.every(r => validCost(r[key]))) return null;
    const cost = measured.reduce((sum, r) => sum + r[key]!, 0);
    return cost > 0 ? usable / cost : null;
  };
  const rate = (key: 'subagent' | 'promoted' | 'overIsolated') => measuredCount > 0 && measured.every(r => typeof r[key] === 'boolean')
    ? measured.filter(r => r[key]).length / measuredCount : null;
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
