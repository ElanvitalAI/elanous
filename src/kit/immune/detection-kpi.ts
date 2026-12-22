import { drillLedgerPath, readDrillLedger } from '../chaos-drill/executor.js';
import { loadChaosCatalog } from '../chaos-drill/catalog.js';

export interface DetectionSample {
  drill: string; monkey: string; universe: string; injectedAt: string; detectedAt: string | null;
  latencyMs: number | null; status: 'undetected' | 'detected' | 'invalid-time';
}

/** Observed drill timestamps only: no inference from healing, verdict, or process age.
 * Re-injections are separate samples; repeated detections cannot move the first observation.
 * Observation: existing chaos ledger. Basis: detect − inject. Handoff: undetected/invalid samples retain drill IDs.
 */
export function detectionKpi(rows: readonly Record<string, unknown>[]) {
  const samples: DetectionSample[] = [];
  const active = new Map<string, DetectionSample>();
  const seen = new Set<string>();
  let orphanDetections = 0;
  for (const row of rows) {
    if (row.phase !== 'inject' && row.phase !== 'detect') continue;
    if (typeof row.drill !== 'string' || typeof row.monkey !== 'string'
      || !['sim', 'test', 'live'].includes(String(row.universe)) || typeof row.at !== 'string') {
      throw new Error('Invalid chaos detection evidence: drill, monkey, universe and timestamp are required');
    }
    const key = JSON.stringify([row.universe, row.drill, row.monkey]);
    if (row.phase === 'inject') {
      const episode = JSON.stringify([key, row.at]);
      if (seen.has(episode)) continue;
      seen.add(episode);
      const sample: DetectionSample = { drill: row.drill, monkey: row.monkey, universe: String(row.universe),
        injectedAt: row.at, detectedAt: null, latencyMs: null,
        status: Number.isFinite(Date.parse(row.at)) ? 'undetected' : 'invalid-time' };
      samples.push(sample);
      active.set(key, sample);
    } else {
      const sample = active.get(key);
      if (!sample) { orphanDetections++; continue; }
      if (sample.detectedAt !== null) continue;
      sample.detectedAt = row.at;
      const latency = Date.parse(row.at) - Date.parse(sample.injectedAt);
      if (!Number.isFinite(latency) || latency < 0) sample.status = 'invalid-time';
      else { sample.latencyMs = latency; sample.status = 'detected'; }
    }
  }
  const universes = ['sim', 'test', 'live'].map(universe => {
    const subset = samples.filter(s => s.universe === universe);
    const values = subset.flatMap(s => s.latencyMs === null ? [] : [s.latencyMs]).sort((a, b) => a - b);
    const percentile = (p: number) => values.length ? values[Math.ceil(values.length * p) - 1]! : null;
    return { universe, injections: subset.length, detected: values.length,
      undetected: subset.filter(s => s.status === 'undetected').length,
      invalid: subset.filter(s => s.status === 'invalid-time').length,
      meanMs: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
      p50Ms: percentile(0.5), p95Ms: percentile(0.95), maxMs: values.at(-1) ?? null };
  });
  return { schema: 'immune-detection-kpi/1', basis: 'chaos-drill-observed-timestamps',
    scope: 'retained-ledger', unit: 'ms', orphanDetections, universes, samples };
}

export function readDetectionKpi(stateRoot: string) {
  const source = drillLedgerPath(stateRoot, loadChaosCatalog());
  return { source, ...detectionKpi(readDrillLedger(source)) };
}
