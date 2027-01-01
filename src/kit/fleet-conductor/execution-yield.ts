import type { ResidenceReceipt } from '../../worker/residence.js';
import { givesNoPr } from './no-pr-goals.js';
import type { FailureOutcome, FleetConductorPolicy } from './index.js';

export type ExecutionPath = 'mission' | 'capsule' | 'subagent';
export type HostClass = 'local' | 'spot';

export interface GoalOutcome {
  graphRunId?: string; stageTimings?: readonly import('../../worker/child-harness-graph.js').CapsuleStageTiming[];
  goal: string; class: 'continue' | 'no-change' | 'environment' | 'pr' | 'commit' | 'handed-over' | 'closed-with-evidence' | 'verified-elsewhere' | 'product-finding' | 'past-promise' | 'lost' | 'cancelled' | FailureOutcome;
  reason: string; wallMin: number | null; peakRssMb: number | null; toolCalls?: number | null; /** the same peak split: without its type checks, and those checks */ bodyPeakMb?: number | null; checkPeakMb?: number | null; body: 'child-harness' | 'subagent';
  failureClass?: string;
  /** Original failure identity supplied by the body, not the later cause classification. */
  reportedReason?: string; failureStage?: string; bodyLastLine?: string;
  /** What the body did on its graph, step by step (run-table/walks.ts). Absent = it did not walk it. */ walk?: string;
  /** the brain the capsule's receipt names (a mission's is on its batch) */ brainRan?: string;
  /** Why it failed, what to do and who does it (fleet-failure-causes.yaml). Absent on work that did not fail. */
  cause?: string; action?: string; owner?: string;
  /** The owner of a failure no rule names has been told. */
  told?: boolean;
  /** Inbox receipt, retained on the source outcome so failed writes can be retried after harvest. */
  inboxCase?: string;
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
  preflightRefused?: Record<string, string>;
  explored?: string[];
}

type PathTotals = { goals: number; outputs: number; rate: number | null };
export type YieldSegments = Record<HostClass, Record<string, Record<ExecutionPath, PathTotals>>>;

/** PR routing counts only recorded PR artifacts; the default also counts evidence-only closures. */
export function executionYield(batches: readonly ExecutionBatch[], since: string, metric: 'outputs' | 'pr' = 'outputs', until?: string): YieldSegments {
  const segments: YieldSegments = { local: Object.create(null), spot: Object.create(null) };
  const seen = new Set<string>();
  const start = Date.parse(since), end = until === undefined ? Infinity : Date.parse(until);
  const finished = batches.filter(b => metric === 'pr'
    ? Number.isFinite(start) && (until === undefined || Number.isFinite(end)) && Number.isFinite(Date.parse(b.finishedAt ?? '')) && Date.parse(b.finishedAt!) >= start && Date.parse(b.finishedAt!) <= end
    : b.finishedAt && b.finishedAt >= since)
    .sort((a, b) => metric === 'pr' ? Date.parse(a.finishedAt!) - Date.parse(b.finishedAt!) : a.finishedAt!.localeCompare(b.finishedAt!));
  for (const b of finished) {
    if (!b.executionPath || !b.hostClass) continue;
    if (metric === 'pr' && b.produced !== undefined && (b.produced === null || typeof b.produced !== 'object' || Array.isArray(b.produced))) continue;
    const kinds = segments[b.hostClass];
    for (const [id, kind] of Object.entries(b.goalKinds ?? {})) {
      if (givesNoPr(id) || b.outcomes?.some(r => r.goal === id && r.class === 'cancelled')) continue;
      if (b.executionPath !== 'mission' && (b.preflightRefused?.[id] || b.outcomes?.some(r => r.goal === id && r.class === 'preflight'))) continue;
      const produced = b.produced?.[id];
      const prArtifact = typeof produced === 'string' && /^(?:pr:[1-9]\d*|proposal:[1-9]\d*:[1-9]\d*|head:[1-9]\d*:[a-f0-9]{7,40})$/i.test(produced) ? produced : undefined;
      // A broken recorded artifact is unreadable, not evidence that a PR was not made.
      if (metric === 'pr' && b.produced && Object.prototype.hasOwnProperty.call(b.produced, id) && !prArtifact) continue;
      const paths = kinds[kind] ??= {
        capsule: { goals: 0, outputs: 0, rate: null },
        subagent: { goals: 0, outputs: 0, rate: null },
        mission: { goals: 0, outputs: 0, rate: null },
      };
      const path = paths[b.executionPath];
      path.goals++;
      const evidence = metric === 'pr' ? prArtifact : produced ?? (b.outcomes?.some(r => r.goal === id && r.class === 'closed-with-evidence') ? `evidence:${id}` : undefined);
      if (evidence && !seen.has(evidence)) {
        path.outputs++;
        seen.add(evidence);
      }
      path.rate = path.outputs / path.goals;
    }
  }
  return segments;
}

/** Is either share of capsules 0? `exploration_share` is the switch, `capsule_share` the size of the draw. */
const capsuleShareOff = (y: Pick<FleetConductorPolicy['yield'], 'explorationShare' | 'capsuleShare'>): boolean => y.explorationShare === 0 || y.capsuleShare === 0;
/** Are capsules stopped? The one answer for the draw, the start and the deferred door. On 1 January 2027 the draw asked `capsule_share` (0.02) and the start
 *  `exploration_share` (0): each first goal of a kind was drawn for a capsule and refused, a refused start did not count as drawn, and 27 goals ended after three refusals. */
export const capsulesStopped = (y: Pick<FleetConductorPolicy['yield'], 'explorationShare' | 'capsuleShare' | 'forcedCapsule'>): boolean => !y.forcedCapsule && capsuleShareOff(y);

export function preferredExecution(
  rates: { mission: PathTotals; capsule: PathTotals } | undefined,
  previous: ExecutionPath | undefined,
  policy: FleetConductorPolicy['yield'],
): { path: ExecutionPath; reason: string } {
  if (capsuleShareOff(policy)) {
    return {
      path: 'mission',
      reason: policy.capsuleShare === 0 ? 'capsule allocation stopped (capsule_share=0)' : 'capsule allocation stopped (exploration_share=0)',
    };
  }
  if (previous === 'subagent') previous = 'capsule';
  const mission = rates?.mission.rate ?? null;
  const capsule = rates?.capsule.rate ?? null;
  if (mission === null || capsule === null || mission === capsule) {
    return { path: previous ?? 'mission', reason: `insufficient separation (mission=${mission}, capsule=${capsule})` };
  }
  const higher = mission > capsule ? 'mission' : 'capsule';
  const gap = Math.abs(mission - capsule);
  if (previous && previous !== higher && gap <= policy.flipMargin) {
    return { path: previous, reason: `yield gap ${gap} within inspector margin ${policy.flipMargin}` };
  }
  return { path: higher, reason: `higher measured yield (mission=${mission}, capsule=${capsule})` };
}

/** Numeric inputs retain the legacy preference-relative exploration contract. */
export function dispatchPath(preferred: ExecutionPath, ordinal: number, shares: number | Pick<FleetConductorPolicy['yield'], 'capsuleShare'>): ExecutionPath {
  if (typeof shares === 'number') {
    const explore = Math.floor((ordinal + 1) * shares) > Math.floor(ordinal * shares);
    return explore ? (preferred === 'mission' ? 'capsule' : 'mission') : preferred;
  }
  const share = shares.capsuleShare;
  if (share === 0) return preferred;
  const explore = Math.ceil((ordinal + 1) * share) > Math.ceil(ordinal * share);
  return explore ? 'capsule' : 'mission';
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
