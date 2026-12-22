/** Bounded, structured completion telemetry: no prompt, argv, environment, path or output. */
export interface BodyCostEvent {
  event: 'body-cost'; at: string; by: string; id: string;
  kind: string; verb: string; platform: string; brain: string; hostClass: string;
  peakGib: number | null; medianGib: number | null; cores: number | null;
  scratchGib: number | null; durationMs: number;
  outcome: 'completed' | 'failed' | 'oom' | 'evicted';
  coverage: 'cgroup' | 'process-tree' | 'shared-increment' | 'unmeasured';
}
const metric = (v: unknown) => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0);
export function validBodyCostEvent(r: Record<string, unknown>): boolean {
  return r.event === 'body-cost' && typeof r.at === 'string' && Number.isFinite(Date.parse(r.at))
    && ['by', 'id', 'kind', 'verb', 'platform', 'brain', 'hostClass'].every(k =>
      typeof r[k] === 'string' && /^[\w.:/@+-]{1,128}$/.test(r[k] as string))
    && ['peakGib', 'medianGib', 'cores', 'scratchGib'].every(k => metric(r[k]))
    && typeof r.durationMs === 'number' && Number.isFinite(r.durationMs) && r.durationMs > 0
    && (r.peakGib === null || r.medianGib === null || Number(r.medianGib) <= Number(r.peakGib))
    && ['completed', 'failed', 'oom', 'evicted'].includes(String(r.outcome))
    && ['cgroup', 'process-tree', 'shared-increment', 'unmeasured'].includes(String(r.coverage));
}
