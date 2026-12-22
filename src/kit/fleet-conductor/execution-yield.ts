import type { ResidenceReceipt } from '../../worker/residence.js';
import type { FailureOutcome, FleetConductorPolicy } from './index.js';

export type ExecutionPath = 'mission' | 'capsule' | 'subagent';
export type HostClass = 'local' | 'spot';

export interface GoalOutcome {
  goal: string; class: 'no-change' | 'environment' | 'pr' | 'closed-with-evidence' | 'verified-elsewhere' | 'lost' | FailureOutcome;
  reason: string; wallMin: number | null; peakRssMb: number | null; body: 'child-harness' | 'subagent';
  failureClass?: string;
  /** The process this body lived in; goals with the same id shared it. */
  residence?: ResidenceReceipt;
}

export interface ExecutionBatch {
  outcomes?: GoalOutcome[];
  at: string;
  finishedAt?: string;
  executionPath?: ExecutionPath;
  hostClass?: HostClass;
  goalKinds?: Record<string, string>;
  produced?: Record<string, string>;
  explored?: string[];
}

type PathTotals = { goals: number; outputs: number; rate: number | null };
export type YieldSegments = Record<HostClass, Record<string, Record<ExecutionPath, PathTotals>>>;

export function executionYield(batches: readonly ExecutionBatch[], since: string): YieldSegments {
  const segments: YieldSegments = { local: Object.create(null), spot: Object.create(null) };
  const seen = new Set<string>();
  const finished = batches.filter(b => b.finishedAt && b.finishedAt >= since)
    .sort((a, b) => a.finishedAt!.localeCompare(b.finishedAt!));
  for (const b of finished) {
    if (!b.executionPath || !b.hostClass) continue;
    const kinds = segments[b.hostClass];
    for (const [id, kind] of Object.entries(b.goalKinds ?? {})) {
      const paths = kinds[kind] ??= {
        capsule: { goals: 0, outputs: 0, rate: null },
        subagent: { goals: 0, outputs: 0, rate: null },
        mission: { goals: 0, outputs: 0, rate: null },
      };
      const path = paths[b.executionPath];
      path.goals++;
      const evidence = b.produced?.[id] ?? (b.outcomes?.some(r => r.goal === id && r.class === 'closed-with-evidence') ? `evidence:${id}` : undefined);
      if (evidence && !seen.has(evidence)) {
        path.outputs++;
        seen.add(evidence);
      }
      path.rate = path.outputs / path.goals;
    }
  }
  return segments;
}

export function preferredExecution(
  rates: { mission: PathTotals; capsule: PathTotals } | undefined,
  previous: ExecutionPath | undefined,
  policy: FleetConductorPolicy['yield'],
): { path: ExecutionPath; reason: string } {
  if (previous === 'subagent') previous = 'capsule';
  const mission = rates?.mission.rate ?? null;
  const capsule = rates?.capsule.rate ?? null;
  if (mission === null || capsule === null || mission === capsule) {
    return { path: previous ?? 'capsule', reason: `insufficient separation (mission=${mission}, capsule=${capsule})` };
  }
  const higher = mission > capsule ? 'mission' : 'capsule';
  const gap = Math.abs(mission - capsule);
  if (previous && previous !== higher && gap <= policy.flipMargin) {
    return { path: previous, reason: `yield gap ${gap} within inspector margin ${policy.flipMargin}` };
  }
  return { path: higher, reason: `higher measured yield (mission=${mission}, capsule=${capsule})` };
}

export function dispatchPath(preferred: ExecutionPath, ordinal: number, share: number): ExecutionPath {
  const explore = Math.ceil((ordinal + 1) * share) > Math.ceil(ordinal * share);
  return explore ? (preferred === 'mission' ? 'capsule' : 'mission') : preferred;
}

export const GOAL_TIMEOUT_PHASES = ['boot', 'install', 'agent', 'tests'] as const;
export type GoalTimeoutPhase = typeof GOAL_TIMEOUT_PHASES[number];

export interface GoalPhaseTiming {
  readonly phase: GoalTimeoutPhase;
  readonly minutes: number;
}

export interface GoalTimeoutMeasurement {
  readonly phases: readonly GoalPhaseTiming[];
  readonly totalMinutes: number;
  readonly dominant: GoalPhaseTiming | null;
  readonly cut: GoalPhaseTiming | null;
  readonly reason: string;
}

const PHASE_SET = new Set<string>(GOAL_TIMEOUT_PHASES);

/** Measure one capsule envelope. Unknown phases and non-finite durations are refused; the longest measured phase is dominant. */
export function measureGoalTimeout(input: readonly { phase?: unknown; minutes?: unknown }[], timeoutMinutes = 90): GoalTimeoutMeasurement | { error: string } {
  if (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0) return { error: 'timeout threshold must be a positive finite number' };
  const phases: GoalPhaseTiming[] = [];
  for (const row of input) {
    if (typeof row.phase !== 'string' || !PHASE_SET.has(row.phase)) return { error: `unknown phase: ${String(row.phase)}` };
    if (typeof row.minutes !== 'number' || !Number.isFinite(row.minutes) || row.minutes < 0) return { error: `invalid duration for ${row.phase}` };
    phases.push({ phase: row.phase as GoalTimeoutPhase, minutes: row.minutes });
  }
  if (!phases.length) return { error: 'no phase timings' };
  const totalMinutes = phases.reduce((sum, row) => sum + row.minutes, 0);
  const dominant = phases.reduce((best, row) => row.minutes > best.minutes ? row : best);
  if (dominant.minutes <= Math.max(timeoutMinutes, totalMinutes) / 2) {
    return { phases, totalMinutes, dominant, cut: null, reason: `no phase exceeds the cut boundary for the ${timeoutMinutes}-minute timeout` };
  }
  return {
    phases, totalMinutes, dominant, cut: dominant,
    reason: `cut ${dominant.phase}: ${dominant.minutes} of ${totalMinutes} minutes dominates the ${timeoutMinutes}-minute timeout`,
  };
}
