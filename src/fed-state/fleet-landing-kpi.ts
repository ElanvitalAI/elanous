// S: main records landings; harvested batch outcomes record execution provenance.
// C: harvester identity is not execution-body identity. Missing evidence cannot mean hand mission.
// Q: how does fleet throughput compare with hand missions over the same clock?
// A: join produced PR identity to harvest outcomes and report trailing [start, end) windows.
// Observation: counts/rates and unattributed bucket. Basis: git commit time + harvest provenance.
// Recovery: restore missing outcomes; CAPSULE-HARVEST-OUTCOME-ROW (#49846) owns production.
import { join } from 'node:path';
import type { ExecutionBatch } from '../kit/fleet-conductor/execution-yield.js';
import { mainCommits } from './main-landings.js';
import { withEnded } from '../kit/fleet-conductor/ended-batches.js';
import { readLargeJson } from '../kit/large-json.js';

const HOUR = 3_600_000;
const HOURS_PER_DAY = 24; // not-policy: 24 hours per day; trailing duration, not a timezone calendar boundary.
type Landing = { ts: string; sha: string; pr?: number };
/** Structural read port for #49846, which is still in flight; no duplicate writer or scheduler. */
export type HarvestBatch = Pick<ExecutionBatch, 'at' | 'finishedAt' | 'executionPath' | 'produced'> & {
  outcomes?: readonly { goal: string; class: string; body?: string }[];
};
export interface LandingRate { landed: number; perHour: number }
export interface FleetLandingWindow {
  start: string; end: string; hours: number;
  fleet: LandingRate; byBody: Record<string, LandingRate>;
  handMission: LandingRate; unattributed: LandingRate;
}
export interface FleetLandingKpi {
  source: 'git:first-parent+harvest-outcomes';
  provenance: 'available' | 'unavailable';
  hourly: FleetLandingWindow; daily: FleetLandingWindow;
}

/** Only a creation receipt (pr:N) attributes a landing. Repair head:N:sha and proposal receipts do not. */
export function fleetLandingKpi(commits: readonly Landing[], now: number,
  batches: readonly HarvestBatch[] | null): FleetLandingKpi {
  const origins = new Map<number, string | null>();
  for (const b of batches ?? []) {
    if (!b || !['capsule', 'subagent', 'mission'].includes(b.executionPath ?? '') || !Array.isArray(b.outcomes)) continue;
    for (const o of b.outcomes) {
      if (!o || o.class !== 'pr' || typeof o.goal !== 'string') continue;
      const receipt = b.produced?.[o.goal];
      const match = typeof receipt === 'string' ? /^pr:([1-9]\d*)$/.exec(receipt) : null;
      if (!match || typeof o.body !== 'string' || !/^[a-z][a-z0-9-]*$/.test(o.body)) continue;
      // Both fleet execution paths share attribution; body still requires harvest evidence.
      const path = b.executionPath === 'subagent' ? 'capsule' : b.executionPath;
      const pr = Number(match[1]), origin = `${path}:${o.body}`;
      if (!Number.isSafeInteger(pr)) continue;
      // Conflicting producers are ambiguous, never resolved by ledger iteration order.
      origins.set(pr, origins.has(pr) && origins.get(pr) !== origin ? null : origin);
    }
  }
  const windows = [1, HOURS_PER_DAY].map(hours => {
    const start = now - hours * HOUR;
    const rate = (): LandingRate => ({ landed: 0, perHour: 0 });
    const row: FleetLandingWindow = { start: new Date(start).toISOString(), end: new Date(now).toISOString(), hours,
      fleet: rate(), byBody: Object.create(null), handMission: rate(), unattributed: rate() };
    const seen = new Set<string>();
    for (const c of commits) {
      const at = Date.parse(c.ts);
      if (!Number.isFinite(at) || at < start || at >= now || seen.has(c.sha)) continue;
      seen.add(c.sha);
      const origin = c.pr === undefined ? null : origins.get(c.pr);
      let bucket = row.unattributed;
      if (origin?.startsWith('capsule:')) {
        row.fleet.landed++;
        bucket = row.byBody[origin.slice('capsule:'.length)] ??= rate();
      } else if (origin?.startsWith('mission:')) bucket = row.handMission;
      bucket.landed++;
    }
    for (const value of [row.fleet, row.handMission, row.unattributed, ...Object.values(row.byBody)]) value.perHour = value.landed / hours;
    return row;
  });
  return { source: 'git:first-parent+harvest-outcomes', provenance: batches === null ? 'unavailable' : 'available', hourly: windows[0]!, daily: windows[1]! };
}

/** A pull request that lands today may come from a body of last week. */
const ENDED_DAYS = 30; // not-policy: only how far back a landing looks for its body
export function readFleetLandingKpi(root: string, now: number): FleetLandingKpi | null {
  const commits = mainCommits(new Date(now - HOURS_PER_DAY * HOUR), new Date(now));
  if (commits === null) return null;
  let batches: HarvestBatch[] | null = null;
  try {
    const ledger = readLargeJson(join(root, 'loop-agents/fleet-conductor/ledger.json'));
    if (ledger?.batches && typeof ledger.batches === 'object' && !Array.isArray(ledger.batches)) batches = Object.values(withEnded(join(root, 'loop-agents/fleet-conductor'), ledger.batches as Record<string, HarvestBatch>, { since: now - ENDED_DAYS * HOURS_PER_DAY * HOUR }));
  } catch { /* Missing/corrupt provenance leaves Git landings unattributed. */ }
  return fleetLandingKpi(commits, now, batches);
}

export function formatFleetLandingKpi(kpi: FleetLandingKpi | null): string {
  if (!kpi) return 'Fleet vs hand-mission landings/h: UNMEASURED (git unavailable)';
  const format = (r: FleetLandingWindow) => {
    const rate = (v: LandingRate) => `${Number(v.perHour.toFixed(3))} (${v.landed})`;
    const bodies = Object.entries(r.byBody).sort(([a], [b]) => a.localeCompare(b)).map(([body, value]) => `${body}=${rate(value)}`).join(', ');
    return `${r.hours}h [${r.start}, ${r.end}): fleet=${rate(r.fleet)} [${bodies}] · hand-mission=${rate(r.handMission)} · unattributed=${rate(r.unattributed)}`;
  };
  return `Fleet vs hand-mission landings/h: ${format(kpi.hourly)}; ${format(kpi.daily)}; provenance=${kpi.provenance}`;
}
