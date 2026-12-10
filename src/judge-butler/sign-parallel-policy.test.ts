import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

interface SignParallelPolicy {
  readonly schema: string;
  readonly version: number;
  readonly concurrency: number;
  readonly min_concurrency: number;
  readonly max_concurrency: number;
  readonly failure_rate_threshold: number;
  readonly degrade_concurrency: number;
  readonly degrade_on: readonly string[];
}

function validateSignParallelPolicy(raw: unknown): SignParallelPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('sign-parallel-policy must parse to a mapping');
  }
  const doc = raw as Record<string, unknown>;
  const concurrency = doc.concurrency;
  const minConcurrency = doc.min_concurrency;
  const maxConcurrency = doc.max_concurrency;
  const degradeConcurrency = doc.degrade_concurrency;
  const threshold = doc.failure_rate_threshold;

  // Source: 내부 문서 `LANE-TRIAGE` — positive concurrency and failure-rate threshold within (0, 1).
  if (typeof concurrency !== 'number' || !Number.isInteger(concurrency) || concurrency <= 0) { // Source: 내부 문서 `LANE-TRIAGE`
    throw new Error('concurrency must be a positive integer');
  }
  if (typeof minConcurrency !== 'number' || !Number.isInteger(minConcurrency) || minConcurrency < 1) { // Source: 내부 문서 `LANE-TRIAGE`
    throw new Error('min_concurrency must be an integer >= 1');
  }
  if (typeof maxConcurrency !== 'number' || !Number.isInteger(maxConcurrency) || maxConcurrency < minConcurrency) {
    throw new Error('max_concurrency must be an integer >= min_concurrency');
  }
  if (concurrency < minConcurrency || concurrency > maxConcurrency) {
    throw new Error('concurrency must stay within [min_concurrency, max_concurrency]');
  }
  if (typeof degradeConcurrency !== 'number' || !Number.isInteger(degradeConcurrency) || degradeConcurrency < 1) { // Source: 내부 문서 `LANE-TRIAGE`
    throw new Error('degrade_concurrency must be a positive integer');
  }
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold <= 0 || threshold >= 1) { // Source: 내부 문서 `LANE-TRIAGE`
    throw new Error('failure_rate_threshold must be strictly between 0 and 1');
  }
  if (!Array.isArray(doc.degrade_on) || doc.degrade_on.length === 0 || !doc.degrade_on.every(x => typeof x === 'string' && x.trim().length > 0)) {
    throw new Error('degrade_on must be a non-empty list of reason names');
  }

  return {
    schema: String(doc.schema ?? ''),
    version: Number(doc.version ?? 0), // Source: 내부 문서 `LANE-TRIAGE`
    concurrency,
    min_concurrency: minConcurrency,
    max_concurrency: maxConcurrency,
    failure_rate_threshold: threshold,
    degrade_concurrency: degradeConcurrency,
    degrade_on: doc.degrade_on as string[],
  };
}

describe('JUDGE-SIGN-PARALLEL-1 · sign-parallel-policy.yaml', () => {
  test('parses with a positive concurrency limit and a failure-rate threshold between 0 and 1', () => {
    const yamlUrl = new URL('./sign-parallel-policy.yaml', import.meta.url);
    const parsed = parse(readFileSync(yamlUrl, 'utf8'));
    const policy = validateSignParallelPolicy(parsed);

    expect(policy).toEqual({
      schema: 'judge-sign-parallel-policy/1',
      version: 1,
      concurrency: 4, // Source: 내부 문서 `LANE-TRIAGE`
      min_concurrency: 1, // Source: 내부 문서 `LANE-TRIAGE`
      max_concurrency: 8, // Source: 내부 문서 `LANE-TRIAGE`
      failure_rate_threshold: 0.25,
      degrade_concurrency: 1,
      degrade_on: ['judge_unavailable', 'judgment_untrusted'],
    });
    expect(Number.isInteger(policy.concurrency)).toBe(true);
    expect(policy.concurrency).toBeGreaterThan(0); // Source: 내부 문서 `LANE-TRIAGE`
    expect(policy.concurrency).toBeGreaterThanOrEqual(policy.min_concurrency);
    expect(policy.concurrency).toBeLessThanOrEqual(policy.max_concurrency);
    expect(policy.failure_rate_threshold).toBeGreaterThan(0); // Source: 내부 문서 `LANE-TRIAGE`
    expect(policy.failure_rate_threshold).toBeLessThan(1); // Source: 내부 문서 `LANE-TRIAGE`
  });

  test('rejects non-positive concurrency and out-of-range failure-rate thresholds', () => {
    const base = parse(readFileSync(new URL('./sign-parallel-policy.yaml', import.meta.url), 'utf8')) as Record<string, unknown>;
    expect(() => validateSignParallelPolicy({ ...base, concurrency: 0 })).toThrow('positive integer'); // Source: 내부 문서 `LANE-TRIAGE`
    expect(() => validateSignParallelPolicy({ ...base, concurrency: -2 })).toThrow('positive integer');
    expect(() => validateSignParallelPolicy({ ...base, failure_rate_threshold: 0 })).toThrow('between 0 and 1'); // Source: 내부 문서 `LANE-TRIAGE`
    expect(() => validateSignParallelPolicy({ ...base, failure_rate_threshold: 1 })).toThrow('between 0 and 1'); // Source: 내부 문서 `LANE-TRIAGE`
    expect(() => validateSignParallelPolicy({ ...base, failure_rate_threshold: 1.5 })).toThrow('between 0 and 1');
  });
});
