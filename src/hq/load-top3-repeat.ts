/** HQ-LOAD-TOP3-REPEAT — test-universe ledger for the top-3 overload causes.
 *  Representative load is injected as samples. Nothing here reads the live host.
 *  The pass line and the cause count live in graphs/policies/hq-load-top3.yaml. */

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export interface HqLoadTop3Policy {
  readonly limit: number;
  readonly top: number;
}

export const hqLoadTop3PolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, 'graphs', 'policies', 'hq-load-top3.yaml');

function positive(v: unknown, key: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
    throw new Error(`hq-load-top3 policy: ${key} must be a positive number`);
  }
  return v;
}

/** A missing or malformed pack throws — a broken policy is loud, never a silent default. */
export function parseHqLoadTop3Policy(text: string): HqLoadTop3Policy {
  const y = (parse(text) ?? {}) as Record<string, unknown>;
  return { limit: positive(y.limit, 'limit'), top: positive(y.top, 'top') };
}

export function loadHqLoadTop3Policy(path = hqLoadTop3PolicyPath()): HqLoadTop3Policy {
  if (!existsSync(path)) throw new Error(`hq-load-top3 policy missing: ${path}`);
  return parseHqLoadTop3Policy(readFileSync(path, 'utf8'));
}

export interface HqLoadTop3Sample {
  readonly cause: string;
  readonly cpu: number;
  readonly load15: number;
}

export interface HqLoadTop3Repair {
  readonly cause: string;
  readonly before: HqLoadTop3Sample;
  readonly after: HqLoadTop3Sample;
  readonly pass: boolean;
  readonly unreadable?: boolean;
}

export interface HqLoadTop3Ledger {
  readonly workload: 'representative';
  readonly top: number;
  readonly limit: number;
  readonly repairs: readonly HqLoadTop3Repair[];
  readonly pass: boolean;
  readonly ledgerWriteFailed?: boolean;
}

export interface HqLoadTop3Inject {
  readonly before: readonly HqLoadTop3Sample[];
  readonly after: readonly HqLoadTop3Sample[];
  /** Cause ids whose measurement cannot be read. */
  readonly unreadable?: readonly string[];
}

function readable(sample: HqLoadTop3Sample): boolean {
  return Number.isFinite(sample.cpu) && Number.isFinite(sample.load15);
}

function underLimit(sample: HqLoadTop3Sample, limit: number): boolean {
  return sample.cpu <= limit || sample.load15 <= limit;
}

/** Repeat a representative workload: rank the top N before-samples, pair each repair, judge against the policy line. */
export function runHqLoadTop3Repeat(inject: HqLoadTop3Inject, policy: HqLoadTop3Policy = loadHqLoadTop3Policy()): HqLoadTop3Ledger {
  const { limit, top } = policy;
  // An unknown peak could outrank every measured cause. Keep it visible and fail closed.
  const peak = (s: HqLoadTop3Sample) => readable(s) ? Math.max(s.cpu, s.load15) : Infinity;
  const ranked = [...inject.before]
    .sort((a, b) => peak(b) - peak(a))
    .slice(0, top);
  const unread = new Set(inject.unreadable ?? []);
  const repairs: HqLoadTop3Repair[] = ranked.map(before => {
    const after = inject.after.find(s => s.cause === before.cause);
    if (unread.has(before.cause) || !readable(before) || !after || !readable(after)) {
      const blank: HqLoadTop3Sample = { cause: before.cause, cpu: Number.NaN, load15: Number.NaN };
      return { cause: before.cause, before, after: after ?? blank, pass: false, unreadable: true };
    }
    return { cause: before.cause, before, after, pass: underLimit(after, limit) };
  });
  const measured = repairs.length === top && repairs.every(r => r.pass);
  return { workload: 'representative', top, limit, repairs, pass: measured };
}
