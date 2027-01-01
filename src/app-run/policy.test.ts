import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAppRunPolicy } from './policy.js';

test('loads the app-run policy from the runtime root and refuses a missing policy', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-run-policy-'));
  const previous = process.env.ELANOUS_RUNTIME_ROOT;
  try {
    process.env.ELANOUS_RUNTIME_ROOT = root;
    expect(() => loadAppRunPolicy()).toThrow();
    const directory = join(root, 'graphs', 'policies');
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'app-run.yaml'), `version: 1
jobs:
  allowed_periods: [1h]
  test_periods: [1m]
  min_period_ms: 3600000
  run_timeout_ms: 12000
  max_concurrent_per_job: 1
  max_history_per_job: 7
  missed_run_policy: skip
  tick_interval_ms: 3000
`);
    const jobs = loadAppRunPolicy().jobs;
    expect(jobs.allowedPeriods).toEqual(['1h']);
    expect(jobs.testPeriods).toEqual(['1m']);
    expect(jobs.minPeriodMs).toBe(3600000);
    expect(jobs.runTimeoutMs).toBe(12000);
    expect(jobs.maxConcurrentPerJob).toBe(1);
    expect(jobs.maxHistoryPerJob).toBe(7);
    expect(jobs.missedRunPolicy).toBe('skip');
    expect(jobs.tickIntervalMs).toBe(3000);
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
    else process.env.ELANOUS_RUNTIME_ROOT = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
