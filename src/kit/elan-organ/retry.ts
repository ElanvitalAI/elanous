import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

export interface OrganRetryPolicy {
  readonly generationStaleSeconds: number;
  readonly backoffSeconds: number;
  readonly maxPerUnit: number;
  /** How long a part waits when no brain could be given to it. */
  readonly brainWaitSeconds?: number;
  readonly stop: { readonly graceSeconds: number; readonly killWaitMs: number };
  readonly lock: { readonly waitMs: number; readonly retryMs: number };
}

function positiveBound(section: unknown, key: string, path: string): number {
  const value = section && typeof section === 'object' ? (section as Record<string, unknown>)[key] : undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`organ retry policy: ${path} must be positive`);
  return value;
}

export function parseOrganRetryPolicy(text: string): OrganRetryPolicy {
  const data: unknown = parse(text);
  if (!data || typeof data !== 'object' || !('version' in data) || data.version !== 1 || !('retry' in data) || !data.retry || typeof data.retry !== 'object') throw new Error('organ retry policy: expected version 1 and retry');
  const retry = data.retry as Record<string, unknown>;
  const backoff = retry.backoff_s;
  const max = retry.max_per_unit;
  if (typeof backoff !== 'number' || !Number.isFinite(backoff) || backoff <= 0 || typeof max !== 'number' || !Number.isSafeInteger(max) || max < 1 || max > 53) throw new Error('organ retry policy: backoff_s must be positive and max_per_unit an integer from 1 to 53');
  const stop = 'stop' in data ? data.stop : undefined;
  const lock = 'lock' in data ? data.lock : undefined;
  return {
    backoffSeconds: backoff, maxPerUnit: max,
    ...(retry.brain_wait_s === undefined ? {} : { brainWaitSeconds: positiveBound(retry, 'brain_wait_s', 'retry.brain_wait_s') }),
    stop: { graceSeconds: positiveBound(stop, 'grace_s', 'stop.grace_s'), killWaitMs: positiveBound(stop, 'kill_wait_ms', 'stop.kill_wait_ms') },
    lock: { waitMs: positiveBound(lock, 'wait_ms', 'lock.wait_ms'), retryMs: positiveBound(lock, 'retry_ms', 'lock.retry_ms') },
    generationStaleSeconds: positiveBound(data, 'generation_stale_s', 'generation_stale_s'),
  };
}

export function loadOrganRetryPolicy(): OrganRetryPolicy {
  return parseOrganRetryPolicy(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/elan-organ-retry.yaml'), 'utf8'));
}
