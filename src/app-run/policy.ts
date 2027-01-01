import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { policiesDir } from '../kit/ops-values/reader.js';
import { parse as parseYaml } from 'yaml';

export type MissedRunPolicy = 'run-once' | 'skip';

export interface AppRunPolicy {
  readonly version: 1;
  readonly jobs: {
    readonly allowedPeriods: readonly string[];
    readonly testPeriods: readonly string[];
    readonly minPeriodMs: number;
    readonly runTimeoutMs: number;
    readonly maxConcurrentPerJob: 1;
    readonly maxHistoryPerJob: number;
    readonly missedRunPolicy: MissedRunPolicy;
    readonly tickIntervalMs: number;
  };
  readonly sleep?: {
    readonly idleTimeoutMs: number;
    readonly healthPeriodMs: number;
  };
}

const PERIOD_MS: Readonly<Record<string, number>> = {
  '1m': 60_000,
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '1d': 24 * 60 * 60_000,
};

export function periodToMs(period: string): number | undefined {
  return PERIOD_MS[period];
}

function asPositiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`app-run.yaml: ${field} must be a positive integer`);
  }
  return value;
}

function asPeriodList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some(item => typeof item !== 'string' || !PERIOD_MS[item])) {
    throw new Error(`app-run.yaml: ${field} must be a non-empty list of known periods`);
  }
  return [...value];
}

export function loadAppRunPolicy(
  policyPath = join(policiesDir(), 'app-run.yaml'),
): AppRunPolicy {
  const raw = readFileSync(policyPath, 'utf8');
  const doc = parseYaml(raw) as Record<string, unknown> | null;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || doc.version !== 1) {
    throw new Error('app-run.yaml: version must be 1');
  }
  const jobs = doc.jobs as Record<string, unknown> | undefined;
  if (!jobs || typeof jobs !== 'object' || Array.isArray(jobs)) {
    throw new Error('app-run.yaml: jobs section is required');
  }
  const allowedPeriods = asPeriodList(jobs.allowed_periods, 'jobs.allowed_periods');
  const testPeriods = asPeriodList(jobs.test_periods, 'jobs.test_periods');
  const minPeriodMs = asPositiveInt(jobs.min_period_ms, 'jobs.min_period_ms');
  const runTimeoutMs = asPositiveInt(jobs.run_timeout_ms, 'jobs.run_timeout_ms');
  const maxConcurrentPerJob = asPositiveInt(jobs.max_concurrent_per_job, 'jobs.max_concurrent_per_job');
  if (maxConcurrentPerJob !== 1) {
    throw new Error('app-run.yaml: jobs.max_concurrent_per_job must be 1');
  }
  const maxHistoryPerJob = asPositiveInt(jobs.max_history_per_job, 'jobs.max_history_per_job');
  const missedRunPolicy = jobs.missed_run_policy;
  if (missedRunPolicy !== 'run-once' && missedRunPolicy !== 'skip') {
    throw new Error('app-run.yaml: jobs.missed_run_policy must be run-once or skip');
  }
  const tickIntervalMs = asPositiveInt(jobs.tick_interval_ms, 'jobs.tick_interval_ms');
  let sleep: AppRunPolicy['sleep'];
  if (doc.sleep !== undefined) {
    const rawSleep = doc.sleep as Record<string, unknown> | null;
    if (!rawSleep || typeof rawSleep !== 'object' || Array.isArray(rawSleep)) {
      throw new Error('app-run.yaml: sleep section must be an object');
    }
    sleep = {
      idleTimeoutMs: asPositiveInt(rawSleep.idle_timeout_ms, 'sleep.idle_timeout_ms'),
      healthPeriodMs: asPositiveInt(rawSleep.health_period_ms, 'sleep.health_period_ms'),
    };
  }
  return {
    version: 1,
    jobs: {
      allowedPeriods,
      testPeriods,
      minPeriodMs,
      runTimeoutMs,
      maxConcurrentPerJob: 1,
      maxHistoryPerJob,
      missedRunPolicy,
      tickIntervalMs,
    },
    ...(sleep ? { sleep } : {}),
  };
}

export const DEFAULT_APP_RUN_POLICY: AppRunPolicy = loadAppRunPolicy();
