import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

/** RSS is in MiB, as in fleet collect's rss_mb; at is the measurement time. */
export interface CapsuleRssMeasurement {
  readonly at: string;
  readonly rss_mb: number | null;
}

export interface CapsuleRssPolicy {
  readonly recent_count: number;
  readonly default_mb: number;
  readonly min_mb: number;
  readonly max_mb: number;
}

/** Read the estimator block independently; the git-read cache policy loader ignores unrelated keys. */
export function loadCapsuleRssPolicy(path = new URL('../kit/git-read-cache/policy.yaml', import.meta.url)): CapsuleRssPolicy {
  const block = (parse(readFileSync(path, 'utf8')) as { capsule_rss?: CapsuleRssPolicy }).capsule_rss;
  if (!block || !Number.isInteger(block.recent_count) || block.recent_count < 1
    || !Number.isFinite(block.min_mb) || block.min_mb <= 0
    || !Number.isFinite(block.max_mb) || block.max_mb < block.min_mb
    || !Number.isFinite(block.default_mb) || block.default_mb < block.min_mb || block.default_mb > block.max_mb) {
    throw new Error('Invalid capsule_rss policy');
  }
  return block;
}

/** Newest valid observations, ties in input order; p90 is nearest rank, matching logs-model-input. */
export function estimateCapsuleRssMb(measurements: readonly CapsuleRssMeasurement[], policy: CapsuleRssPolicy): number {
  if (!Number.isInteger(policy.recent_count) || policy.recent_count < 1
    || !Number.isFinite(policy.min_mb) || policy.min_mb <= 0
    || !Number.isFinite(policy.max_mb) || policy.max_mb < policy.min_mb
    || !Number.isFinite(policy.default_mb) || policy.default_mb < policy.min_mb || policy.default_mb > policy.max_mb) {
    throw new Error('Invalid capsule_rss policy');
  }
  const values = measurements.map((row, index) => ({ rss: row.rss_mb, time: Date.parse(row.at), index }))
    .filter((row): row is { rss: number; time: number; index: number } =>
      typeof row.rss === 'number' && Number.isFinite(row.rss) && row.rss >= 0 && Number.isFinite(row.time))
    .sort((a, b) => b.time - a.time || a.index - b.index)
    .slice(0, policy.recent_count)
    .map(row => row.rss)
    .sort((a, b) => a - b);
  if (!values.length) return policy.default_mb;
  return Math.min(policy.max_mb, Math.max(policy.min_mb, values[Math.ceil(values.length * 0.9) - 1]!));
}
