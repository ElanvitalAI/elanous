import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const policyUrl = new URL('../../graphs/policies/signal-receptors.yaml', import.meta.url);
const minuteMs = Date.parse('1970-01-01T00:01:00Z') - Date.parse('1970-01-01T00:00:00Z');

export interface PerceptionFreshnessInput {
  observedAt: string | null;
  now?: Date;
  maxAgeMin?: number;
}

export function evaluatePerceptionFreshness(input: PerceptionFreshnessInput) {
  const maxAgeMin = input.maxAgeMin ?? (parse(readFileSync(policyUrl, 'utf8')) as { defaults: { freshness_slo_min: number } }).defaults.freshness_slo_min;
  const now = (input.now ?? new Date()).getTime();
  const observed = input.observedAt === null ? NaN : Date.parse(input.observedAt);
  const ageMin = Number.isFinite(now) && Number.isFinite(observed) ? Math.round((now - observed) / minuteMs) : null;
  const fresh = ageMin !== null && Number.isFinite(maxAgeMin) && ageMin <= maxAgeMin;
  return {
    status: fresh ? 'fresh' as const : 'stale' as const,
    reason: fresh ? 'within-freshness-limit' as const : 'perception-stale' as const,
    nextAction: fresh ? 'continue' as const : 'refresh observation before deciding' as const,
    observedAt: input.observedAt,
    ageMin,
    maxAgeMin,
  };
}
