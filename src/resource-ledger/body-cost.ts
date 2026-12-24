// Observation: one completion on the world ledger. Decision: fresh p95 + explicit margin, otherwise estimated.
// Recovery: OOM/eviction immediately raises the reservation; this reader never stops running work.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import { recordWorldEvents, readResourceLedgerShared, resourceLedgerPath } from './resource-ledger.js';
import { validBodyCostEvent, type BodyCostEvent } from './body-cost-event.js';
export type { BodyCostEvent } from './body-cost-event.js';
export interface BodyCostPolicy {
  probe_timeout_ms: number; window_ms: number; fresh_ms: number; min_samples: number; max_samples: number; margin: number;
  fallback: Record<string, { gib: number; cores: number }>;
}
export function bodyCostPolicy(): BodyCostPolicy {
  const p = parse(readFileSync(join(policiesDir(), 'body-cost.yaml'), 'utf8')) as BodyCostPolicy;
  for (const k of ['probe_timeout_ms', 'window_ms', 'fresh_ms', 'min_samples', 'max_samples', 'margin'] as const)
    if (!Number.isFinite(p[k]) || p[k] <= 0) throw Error(`Invalid body-cost policy: ${k}`);
  p.margin = Math.max(1, p.margin);
  p.min_samples = Math.max(1, Math.ceil(p.min_samples));
  p.max_samples = Math.max(p.min_samples, Math.ceil(p.max_samples));
  p.fresh_ms = Math.min(p.window_ms, p.fresh_ms);
  for (const f of Object.values(p.fallback))
    if (![f.gib, f.cores].every(v => Number.isFinite(v) && v > 0)) throw Error('Invalid body-cost fallback');
  return p;
}
export function recordBodyCost(row: BodyCostEvent, path = resourceLedgerPath()): void {
  if (!validBodyCostEvent(row as unknown as Record<string, unknown>)) throw Error('Invalid body-cost event');
  // Copy the allowlist: even an untyped caller cannot persist arbitrary extra fields.
  const { event, at, by, id, kind, verb, platform, brain, hostClass, peakGib, medianGib, cores, scratchGib, durationMs, outcome, coverage } = row;
  recordWorldEvents([{ event, at, by, id, kind, verb, platform, brain, hostClass, peakGib, medianGib, cores, scratchGib, durationMs, outcome, coverage }], path);
}
const quantile = (values: number[], q: number): number | null =>
  values.length ? values.sort((a, b) => a - b)[Math.ceil(values.length * q) - 1]! : null;
export interface BodyCostContext { path?: string; now?: number; policy?: BodyCostPolicy }
/** Optional selectors aggregate conservatively: enough fresh observations are required in EVERY represented bucket. */
export function bodyCost(kind: string, verb?: string, platform?: string, ctx: BodyCostContext = {}) {
  const p = ctx.policy ?? bodyCostPolicy(), now = ctx.now ?? Date.now();
  const fallback = p.fallback[kind];
  if (!fallback) throw Error(`Unknown body kind: ${kind}`);
  const events = readResourceLedgerShared(ctx.path).filter((e): e is BodyCostEvent => e.event === 'body-cost'
    && e.kind === kind && (!verb || e.verb === verb) && (!platform || e.platform === platform) && Date.parse(e.at) <= now);
  const seen = new Set<string>();
  const unique = [...events].reverse().filter(e => { if (seen.has(e.id)) return false; seen.add(e.id); return true; });
  const failures = events.filter(e => (e.outcome === 'oom' || e.outcome === 'evicted') && e.peakGib !== null)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const lastFailure = failures[0] ?? null;
  const recent = unique.filter(e => now - Date.parse(e.at) <= Math.min(p.window_ms, p.fresh_ms));
  const groups = new Map<string, BodyCostEvent[]>();
  for (const e of recent.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))) {
    const key = JSON.stringify([e.verb, e.platform]);
    const bucket = groups.get(key) ?? [];
    if (bucket.length < p.max_samples) bucket.push(e);
    groups.set(key, bucket);
  }
  const buckets = [...groups.entries()].map(([key, rows]) => {
    const valid = rows.filter(e => e.coverage !== 'unmeasured' && e.peakGib !== null && e.peakGib > 0 && e.medianGib !== null && e.cores !== null && e.cores > 0);
    const stats = (field: 'peakGib' | 'medianGib' | 'cores' | 'scratchGib' | 'durationMs') => {
      const values = valid.map(e => e[field]).filter((v): v is number => v !== null);
      return { p50: quantile([...values], .5), p95: quantile(values, .95) };
    };
    const ageMs = valid.length ? now - Date.parse(valid[0]!.at) : null;
    return { key, samples: valid.length, ageMs, measured: valid.length >= p.min_samples && ageMs !== null && ageMs <= p.fresh_ms,
      peakGib: stats('peakGib'), medianGib: stats('medianGib'), cores: stats('cores'), scratchGib: stats('scratchGib'), durationMs: stats('durationMs') };
  });
  const measured = buckets.length > 0 && buckets.every(b => b.measured);
  const gib = measured ? Math.max(...buckets.map(b => b.peakGib.p95!)) * p.margin : fallback.gib;
  const cores = measured ? Math.max(...buckets.map(b => b.cores.p95!)) * p.margin : fallback.cores;
  return { kind, verb, platform, source: measured ? 'measured' as const : 'estimated' as const, margin: p.margin,
    gib: Math.max(gib, (lastFailure?.peakGib ?? 0) * p.margin), cores, fallback,
    samples: buckets.reduce((n, b) => n + b.samples, 0), buckets, lastFailure };
}
/** Admission room only; running work remains owned by its existing lease. */
export function bodyRoom(cost: ReturnType<typeof bodyCost>, host: { freeGib: number; freeCores: number }) {
  if (![host.freeGib, host.freeCores].every(v => Number.isFinite(v) && v >= 0)) return 0;
  return Math.max(0, Math.floor(Math.min(host.freeGib / cost.gib, host.freeCores / cost.cores)));
}
