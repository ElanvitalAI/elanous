import type { SupervisorLogRow } from './supervisor-metrics.js';

export interface ChildHarnessMetric {
  host: string;
  brain: string | null;
  completed: number;
  succeeded: number;
  successRate: number;
  /** Elapsed capsule time ending without a successful result, not CPU time. */
  lostMinutes: number;
}

/** Terminal rows carry elapsed time, including starts before the query window. */
export function childHarnessMetrics(rows: readonly SupervisorLogRow[]): ChildHarnessMetric[] {
  const groups = new Map<string, ChildHarnessMetric>();
  const seen = new Set<string>();
  for (const row of rows) {
    const d = row.data;
    if (row.category !== 'child-harness' || row.event !== 'harvest' || !d
      || typeof d.capsuleId !== 'string' || typeof d.host !== 'string'
      || typeof d.ok !== 'boolean' || typeof d.elapsedMs !== 'number'
      || !Number.isFinite(d.elapsedMs) || d.elapsedMs < 0) continue;
    const identity = JSON.stringify([d.host, d.capsuleId]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const brain = typeof d.brain === 'string' && d.brain ? d.brain : null;
    const key = JSON.stringify([d.host, brain]);
    const group = groups.get(key) ?? { host: d.host, brain, completed: 0, succeeded: 0, successRate: 0, lostMinutes: 0 };
    group.completed++;
    if (d.ok) group.succeeded++;
    else group.lostMinutes += d.elapsedMs / 60_000;
    group.successRate = group.succeeded / group.completed;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.host.localeCompare(b.host) || (a.brain ?? '').localeCompare(b.brain ?? ''));
}
