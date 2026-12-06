import type { FleetConductorPolicy } from './index.js';

export type ExecutionPath = 'mission' | 'capsule';
export type HostClass = 'local' | 'spot';

export interface ExecutionBatch {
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
        mission: { goals: 0, outputs: 0, rate: null },
      };
      const path = paths[b.executionPath];
      path.goals++;
      const evidence = b.produced?.[id];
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
