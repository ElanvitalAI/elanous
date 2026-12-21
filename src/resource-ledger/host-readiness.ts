import { readResourceLedger, resourceLedgerPath, type HostReadinessHeartbeat } from './resource-ledger.js';
import { resolveFacts } from '../kit/resource-facts/facts.js';
import { readinessCurrent } from '../kit/host-readiness/index.js';
import { foldWorld } from './world-registry.js';
import { debug } from '../debug/log.js';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { HostFact, HostRole } from '../kit/resource-facts/types.js';

/** Evaluate the start policy independently of a VM's stop-protection (keep-on). */
export function vmStartEligible(
  host: Pick<HostFact, 'roles' | 'paid' | 'paidApproved' | 'hq' | 'state'> & { keepOff?: boolean; keepOn?: boolean },
  startRole: HostRole,
): boolean {
  return !host.keepOff && host.state !== 'retired' && host.state !== 'removed'
    && host.roles.includes(startRole) && host.paid && host.paidApproved && !host.hq;
}

type VmStartState = { eligible: boolean; keepOff: boolean; keepOn?: boolean; state: string };
type VmStartDecision = { eligible: true } | { eligible: false; reason: 'keep-off' | 'retired' | 'ineligible' };

/** Keep explicit start prohibitions ahead of the caller's existing eligibility decision. */
export function evaluateVmStartEligibility(vm: VmStartState): VmStartDecision {
  if (vm.keepOff) return { eligible: false, reason: 'keep-off' };
  if (vm.state === 'retired') return { eligible: false, reason: 'retired' };
  if (!vm.eligible) return { eligible: false, reason: 'ineligible' };
  return { eligible: true };
}

export type HostReadinessGrade = 'green' | 'yellow' | 'red' | 'black';
export type HostReadinessState = {
  host: string;
  grade?: HostReadinessGrade;
  symbol?: '🟢' | '🟡' | '🔴' | '⚫';
  verdict: 'READY' | 'BLOCKED' | 'UNMEASURED';
  at: string;
  stale?: boolean;
  freshness?: 'fresh' | 'stale' | 'down' | 'unmeasured';
  failed: string[];
  reason?: string;
  sample?: HostReadinessHeartbeat['sample'];
  tools?: Record<string, boolean>;
};

// Source: RESOURCE-HOST-HEARTBEAT-LEDGER owns the existing 24h historical-stale boundary.
const HOST_READINESS_STALE_MS = 24 * 60 * 60 * 1_000;
// Source: RESOURCE-HEARTBEAT-COLLECT-CRON 0.3.10 adds batch freshness without replacing that boundary.
const HOST_READINESS_BATCH_STALE_MS = 5 * 60 * 1_000;
const HOST_READINESS_DOWN_MS = 15 * 60 * 1_000;
// Source: BRIEF-LOCAL-FIRST-PLACEMENT-1111.md, rubric v1 thresholds for green/yellow host health.
const HOST_READINESS_RUBRIC = {
  green: { loadPercent: 40, load15Percent: 50, memoryAvailablePercent: 30, diskUsedPercent: 85 },
  yellow: { loadPercent: 70, load15Percent: 80, memoryAvailablePercent: 15, diskUsedPercent: 90 },
} as const;

function stateForHeartbeat(heartbeat: HostReadinessHeartbeat, now: Date): HostReadinessState {
  if (!heartbeat.sample) {
    const reason = heartbeat.gateProtected ? 'gate-protected' : heartbeat.maintenance ? 'maintenance'
      : !heartbeat.sshAvailable ? 'ssh-unavailable' : 'metrics-unavailable';
    const ageMs = now.getTime() - Date.parse(heartbeat.freshnessAt ?? heartbeat.at);
    if (ageMs < 0 || ageMs >= HOST_READINESS_STALE_MS) {
      const historicalReason = ageMs < 0 ? 'heartbeat-from-future' : 'heartbeat-stale';
      return { host: heartbeat.host, grade: 'black', symbol: '⚫', verdict: 'UNMEASURED', at: heartbeat.at,
        stale: true, freshness: ageMs < 0 ? 'unmeasured' : 'down', failed: [historicalReason], reason: historicalReason, tools: heartbeat.tools };
    }
    const freshness = ageMs >= HOST_READINESS_DOWN_MS ? 'down'
      : ageMs >= HOST_READINESS_BATCH_STALE_MS ? 'stale' : 'unmeasured';
    return { host: heartbeat.host, grade: 'black', symbol: '⚫', verdict: freshness === 'down' ? 'BLOCKED' : 'UNMEASURED', at: heartbeat.at,
      stale: false, freshness, failed: [reason], reason, tools: heartbeat.tools };
  }
  const ageMs = now.getTime() - Date.parse(heartbeat.freshnessAt ?? heartbeat.at);
  if (ageMs < 0) {
    return { host: heartbeat.host, grade: 'black', symbol: '⚫', verdict: 'UNMEASURED', at: heartbeat.at,
      stale: true, freshness: 'unmeasured', failed: ['heartbeat-from-future'], reason: 'heartbeat-from-future',
      ...(heartbeat.sample ? { sample: heartbeat.sample } : {}), tools: heartbeat.tools };
  }
  if (ageMs >= HOST_READINESS_STALE_MS) {
    return { host: heartbeat.host, grade: 'black', symbol: '⚫', verdict: 'UNMEASURED', at: heartbeat.at,
      stale: true, freshness: 'down', failed: ['heartbeat-stale'], reason: 'heartbeat-stale',
      ...(heartbeat.sample ? { sample: heartbeat.sample } : {}), tools: heartbeat.tools };
  }
  if (ageMs >= HOST_READINESS_DOWN_MS) {
    return { host: heartbeat.host, grade: 'black', symbol: '⚫', verdict: 'BLOCKED', at: heartbeat.at,
      stale: false, freshness: 'down', failed: ['heartbeat-down'], reason: 'heartbeat-down',
      ...(heartbeat.sample ? { sample: heartbeat.sample } : {}), tools: heartbeat.tools };
  }
  if (ageMs >= HOST_READINESS_BATCH_STALE_MS) {
    return { host: heartbeat.host, grade: 'black', symbol: '⚫', verdict: 'UNMEASURED', at: heartbeat.at,
      stale: false, freshness: 'stale', failed: ['heartbeat-stale'], reason: 'heartbeat-stale',
      ...(heartbeat.sample ? { sample: heartbeat.sample } : {}), tools: heartbeat.tools };
  }
  if (heartbeat.gateProtected || heartbeat.maintenance || !heartbeat.sshAvailable || !heartbeat.sample) {
    const reason = heartbeat.gateProtected ? 'gate-protected' : heartbeat.maintenance ? 'maintenance'
      : !heartbeat.sshAvailable ? 'ssh-unavailable' : 'metrics-unavailable';
    return { host: heartbeat.host, grade: 'black', symbol: '⚫', verdict: 'UNMEASURED', at: heartbeat.at,
      stale: false, freshness: 'fresh', failed: [reason], reason, ...(heartbeat.sample ? { sample: heartbeat.sample } : {}), tools: heartbeat.tools };
  }

  const { sample } = heartbeat;
  const diskUsedPercent = Math.max(sample.rootDiskUsedPercent, sample.tmpDiskUsedPercent);
  const withinGreen = sample.loadPercent < HOST_READINESS_RUBRIC.green.loadPercent
    && sample.load15Percent < HOST_READINESS_RUBRIC.green.load15Percent
    && sample.memoryAvailablePercent > HOST_READINESS_RUBRIC.green.memoryAvailablePercent
    && diskUsedPercent < HOST_READINESS_RUBRIC.green.diskUsedPercent;
  const withinYellow = sample.loadPercent < HOST_READINESS_RUBRIC.yellow.loadPercent
    && sample.load15Percent < HOST_READINESS_RUBRIC.yellow.load15Percent
    && sample.memoryAvailablePercent > HOST_READINESS_RUBRIC.yellow.memoryAvailablePercent
    && diskUsedPercent < HOST_READINESS_RUBRIC.yellow.diskUsedPercent;
  const grade: HostReadinessGrade = withinGreen ? 'green' : withinYellow ? 'yellow' : 'red';
  const symbol = grade === 'green' ? '🟢' : grade === 'yellow' ? '🟡' : '🔴';
  return { host: heartbeat.host, grade, symbol, verdict: grade === 'red' ? 'BLOCKED' : 'READY', at: heartbeat.at,
    stale: false, freshness: 'fresh', failed: grade === 'red' ? ['rubric-v1-threshold'] : [], sample, tools: heartbeat.tools };
}

/** Project the latest Nexus ledger heartbeat per host; stale or unavailable hosts never appear ready. */
export function heartbeatDiagnostics(events: ReturnType<typeof readResourceLedger>, now = new Date()): HostReadinessState[] {
  const latest = new Map<string, HostReadinessHeartbeat>();
  for (const event of events) {
    if (event.event !== 'host-readiness-heartbeat') continue;
    const previous = latest.get(event.heartbeat.host);
    // Delayed delivery must not let an older healthy sample erase newer maintenance or gate state.
    if (!previous || Date.parse(event.heartbeat.at) >= Date.parse(previous.at)) latest.set(event.heartbeat.host, event.heartbeat);
  }
  return [...latest.values()].map(heartbeat => stateForHeartbeat(heartbeat, now));
}

function readLegacyHostReadiness(path: string): HostReadinessState[] {
  if (!existsSync(path)) return [];
  const rows = readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean);
  if (rows.shift() !== 'host\titem\tstatus\trepaired\tat\tdetail') throw new Error('host readiness ledger header invalid');
  const latest = new Map<string, HostReadinessState>();
  for (const row of rows) {
    const fields = row.split('\t');
    if (fields.length !== 6) throw new Error('host readiness ledger row invalid');
    const [host, item, status, , at, detail] = fields;
    if (item !== 'verdict') continue;
    if (!host || (status !== 'READY' && status !== 'BLOCKED' && status !== 'UNMEASURED') || !at || !Number.isFinite(Date.parse(at))) {
      throw new Error('host readiness verdict invalid');
    }
    const previous = latest.get(host);
    if (!previous || Date.parse(at) >= Date.parse(previous.at)) latest.set(host, { host, verdict: status, at,
      failed: status === 'BLOCKED' && detail ? detail.split(',').filter(Boolean) : [],
      ...(status === 'UNMEASURED' ? { reason: detail.replace(/^reason=/, '') } : {}) });
  }
  return [...latest.values()];
}

// Heartbeat grades are diagnostic comparisons only. Never donate their verdict or timestamp to the world row.
const reported = new Set<string>();
export function projectHostReadiness(events: ReturnType<typeof readResourceLedger>, now = new Date(),
  legacy: HostReadinessState[] = [], report = (message: string) => debug.log('resource-facts', 'readiness-conflict', { message }, { level: 'warn' }),
  actors = foldWorld(events, now).actors): HostReadinessState[] {
  const facts = resolveFacts({ actors, ledger: null, policy: null, now });
  const prior = new Map<string, HostReadinessState[]>();
  for (const sample of [...heartbeatDiagnostics(events, now), ...legacy]) {
    prior.set(sample.host, [...(prior.get(sample.host) ?? []), sample]);
  }
  const rows: HostReadinessState[] = [];
  for (const f of facts.hosts) {
    if (!f.readiness) continue;
    const row = readinessCurrent(f);
    const verdict = !row ? 'UNMEASURED' : row.verdict === 'ready' ? 'READY' : 'BLOCKED';
    if (prior.get(f.host)?.some(s => s.verdict !== verdict) && !reported.has(f.host)) {
      reported.add(f.host);
      try { report(`${f.host}: ignored heartbeat/TSV disagreement · world readiness ${verdict}`); }
      catch { /* observation cannot change admission */ }
    }
    rows.push({ host: f.host, at: f.readiness.at, verdict, failed: [...(row?.failed ?? [])],
      reason: row ? row.reason : 'readiness void' });
  }
  return rows;
}

export function readHostReadiness(path = resourceLedgerPath(), legacyPath = process.env.ELANOUS_HOST_READINESS_LEDGER
  ?? join(homedir(), 'elanous-hq/seat-state/OP/host-readiness.tsv'), report?: (message: string) => void): HostReadinessState[] {
  let legacy: HostReadinessState[] = [];
  try { legacy = readLegacyHostReadiness(legacyPath); }
  catch { /* corrupt legacy data must never block the world view */ }
  return projectHostReadiness(readResourceLedger(path), new Date(), legacy, report);
}
