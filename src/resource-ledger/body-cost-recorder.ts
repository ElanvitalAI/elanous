import { bodyCostPolicy, recordBodyCost, type BodyCostEvent } from './body-cost.js';
/** Samples come from existing lifecycle probes; this recorder creates no timer or child process. */
export interface BodyUsage { gib: number | null; peakGib?: number | null; cpuSeconds: number | null; scratchGib: number | null }
export type BodyIdentity = Pick<BodyCostEvent, 'id' | 'kind' | 'verb' | 'platform' | 'brain' | 'hostClass' | 'coverage'>;
export function bodyCostRecorder(identity: BodyIdentity, opts: { path?: string; now?: () => number; append?: typeof recordBodyCost } = {}) {
  const policy = bodyCostPolicy();
  if (!policy.fallback[identity.kind]) throw Error('Unknown body kind');
  const now = opts.now ?? Date.now, start = now();
  const memory: number[] = [];
  let peak: number | null = null, cpu: number | null = null, scratch: number | null = null, done = false;
  const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  return {
    observe(sample: BodyUsage) {
      if (done) return;
      if (finite(sample.gib)) {
        // Bounded systematic thinning preserves the lifetime, rather than retaining just the final tail.
        if (memory.length >= policy.max_samples) memory.splice(0, memory.length, ...memory.filter((_, i) => i % 2 === 0));
        memory.push(sample.gib); peak = Math.max(peak ?? 0, sample.gib);
      }
      if (finite(sample.peakGib)) peak = Math.max(peak ?? 0, sample.peakGib);
      if (finite(sample.cpuSeconds)) cpu = Math.max(cpu ?? 0, sample.cpuSeconds);
      if (finite(sample.scratchGib)) scratch = Math.max(scratch ?? 0, sample.scratchGib);
    },
    end(outcome: BodyCostEvent['outcome']) {
      if (done) return;
      const end = now(), durationMs = Math.max(1, end - start);
      const sorted = [...memory].sort((a, b) => a - b);
      const row: BodyCostEvent = { ...identity, event: 'body-cost', by: 'body-recorder', at: new Date(end).toISOString(),
        durationMs, peakGib: peak, medianGib: sorted.length ? sorted[Math.ceil(sorted.length / 2) - 1]! : null,
        cores: cpu === null ? null : cpu / (durationMs / 1000), scratchGib: scratch, outcome };
      (opts.append ?? recordBodyCost)(row, opts.path); done = true;
    },
  };
}
