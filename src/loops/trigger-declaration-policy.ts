import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseFailureWhyMax } from '../graph-runner/failure-reason.js';
import { parseMemoPolicy } from './trigger-memo.js';

/** Declaration defaults — graphs/policies/trigger-registry.yaml (read once per process; a malformed pack throws). */
export interface TriggerDeclDefaults { goalDeadlineMin: number; maxAttempts: number; backoffSec: number[]; cutoverAfter: number; staleAfterMin: number; memo?: ReturnType<typeof parseMemoPolicy>
  /** LAND-TICK-FAIL-REASON-VISIBLE: `failure_why.max_chars` — the cap of a failed tick's one-line why (absent block = uncut). */
  failureWhyMaxChars?: number }
export const triggerRegistryPolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'trigger-registry.yaml');

/** Pure: the pack text → defaults. Throws on a missing or negative key. */
export function parseTriggerRegistryPolicy(text: string, root = resolve(import.meta.dir, '../..')): TriggerDeclDefaults {
  const y = (parseYaml(text) ?? {}) as { version?: unknown; defaults?: Record<string, unknown>; memo?: unknown; failure_why?: unknown };
  if (y.version !== 1) throw new Error('trigger-registry policy: version must be 1');
  const n = (k: string): number => {
    const v = y.defaults?.[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`trigger-registry policy: defaults.${k} must be a number ≥ 0`);
    return v;
  };
  const backoff = y.defaults?.backoff_sec;
  if (!Array.isArray(backoff) || !backoff.length || !backoff.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0))
    throw new Error('trigger-registry policy: defaults.backoff_sec must be a non-empty list of numbers ≥ 0');
  return { goalDeadlineMin: n('goal_deadline_min'), maxAttempts: n('max_attempts'), backoffSec: backoff as number[],
    cutoverAfter: n('cutover_after'), staleAfterMin: n('stale_after_min'), ...(y.memo === undefined ? {} : { memo: parseMemoPolicy(y.memo, root) }),
    ...(y.failure_why === undefined ? {} : { failureWhyMaxChars: parseFailureWhyMax(y) }) };
}

let declDefaults: TriggerDeclDefaults | undefined;
export function triggerDeclDefaults(): TriggerDeclDefaults {
  return declDefaults ??= parseTriggerRegistryPolicy(readFileSync(triggerRegistryPolicyPath(), 'utf8'));
}
